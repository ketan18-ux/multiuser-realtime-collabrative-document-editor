/**
 * Document Collaboration Room Manager for E4.
 *
 * Manages active connections per document room:
 *  - Supports multiple documents simultaneously.
 *  - Supports multiple collaborators per document.
 *  - Supports multiple concurrent connections/tabs from the same user safely.
 *  - Tracks lightweight collaborator presence (userId, displayName, status) without
 *    exposing sensitive fields (password hashes, session tokens).
 *  - Automatically cleans up empty rooms to prevent memory leaks.
 */
export const DEFAULT_MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MB slow-client buffer cap

export class RoomManager {
  constructor({ maxBufferedAmountBytes = DEFAULT_MAX_BUFFERED_BYTES } = {}) {
    this.maxBufferedAmountBytes = maxBufferedAmountBytes;
    /**
     * docId -> Map<connectionId, { connectionId, ws, user: { id, name }, permission, joinedAt }>
     * @type {Map<string, Map<string, object>>}
     */
    this.rooms = new Map();
    /**
     * connectionId -> Set<docId>
     * @type {Map<string, Set<string>>}
     */
    this.connectionDocs = new Map();
  }

  /**
   * Adds an authenticated & authorized connection to `docId`'s room.
   */
  joinRoom(docId, { connectionId, ws, user, permission }) {
    if (!docId || !connectionId || !user?.id) {
      throw new Error('joinRoom requires docId, connectionId, and authenticated user.');
    }

    let room = this.rooms.get(docId);
    if (!room) {
      room = new Map();
      this.rooms.set(docId, room);
    }

    const memberEntry = {
      connectionId,
      ws,
      user: {
        id: user.id,
        name: user.name || 'Collaborator',
      },
      permission,
      joinedAt: new Date().toISOString(),
    };
    room.set(connectionId, memberEntry);

    let docsForConn = this.connectionDocs.get(connectionId);
    if (!docsForConn) {
      docsForConn = new Set();
      this.connectionDocs.set(connectionId, docsForConn);
    }
    docsForConn.add(docId);

    return {
      docId,
      connectionId,
      collaborators: this.getCollaborators(docId),
    };
  }

  /**
   * Removes `connectionId` from `docId`'s room and cleans up the room if empty.
   */
  leaveRoom(docId, connectionId) {
    const room = this.rooms.get(docId);
    if (!room) return { removed: false, roomEmpty: true, collaborators: [] };

    const existed = room.delete(connectionId);
    const docsForConn = this.connectionDocs.get(connectionId);
    if (docsForConn) {
      docsForConn.delete(docId);
      if (docsForConn.size === 0) {
        this.connectionDocs.delete(connectionId);
      }
    }

    const roomEmpty = room.size === 0;
    if (roomEmpty) {
      this.rooms.delete(docId);
    }

    return {
      removed: existed,
      roomEmpty,
      collaborators: roomEmpty ? [] : this.getCollaborators(docId),
    };
  }

  /**
   * Removes `connectionId` from all rooms it had joined (called on socket close/disconnect).
   * Returns an array of `{ docId, user, collaborators }` for rooms that were affected.
   */
  removeConnection(connectionId) {
    const docsForConn = this.connectionDocs.get(connectionId);
    if (!docsForConn) return [];

    const affected = [];
    for (const docId of Array.from(docsForConn)) {
      const room = this.rooms.get(docId);
      const entry = room?.get(connectionId);
      const { roomEmpty, collaborators } = this.leaveRoom(docId, connectionId);
      affected.push({
        docId,
        user: entry?.user || null,
        roomEmpty,
        collaborators,
      });
    }
    this.connectionDocs.delete(connectionId);
    return affected;
  }

  /**
   * Returns true if `connectionId` is currently joined to `docId`.
   */
  isMemberOfRoom(docId, connectionId) {
    return this.rooms.get(docId)?.has(connectionId) ?? false;
  }

  /**
   * Returns the room membership entry for `(docId, connectionId)`.
   */
  getMemberEntry(docId, connectionId) {
    return this.rooms.get(docId)?.get(connectionId) ?? null;
  }

  /**
   * Returns deduplicated collaborator presence list for `docId` (safe public fields only).
   */
  getCollaborators(docId) {
    const room = this.rooms.get(docId);
    if (!room) return [];

    const byUserId = new Map();
    for (const entry of room.values()) {
      if (!byUserId.has(entry.user.id)) {
        byUserId.set(entry.user.id, {
          userId: entry.user.id,
          displayName: entry.user.name,
          status: 'online',
        });
      }
    }
    return Array.from(byUserId.values());
  }

  /**
   * Broadcasts a serialized protocol message to all open sockets in `docId`,
   * optionally excluding `excludeConnectionId`.
   */
  broadcastToRoom(docId, serializedMessage, { excludeConnectionId = null } = {}) {
    const room = this.rooms.get(docId);
    if (!room) return 0;

    let sentCount = 0;
    for (const [connId, entry] of room.entries()) {
      if (excludeConnectionId && connId === excludeConnectionId) {
        continue;
      }
      if (entry.ws && entry.ws.readyState === 1) {
        // Backpressure guard: skip paused/stalled sockets whose send queue exceeds the cap;
        // they will reconcile via SYNC_REQ when their connection drains or reconnects.
        if (
          typeof entry.ws.bufferedAmount === 'number' &&
          entry.ws.bufferedAmount > this.maxBufferedAmountBytes
        ) {
          continue;
        }
        try {
          entry.ws.send(serializedMessage);
          sentCount += 1;
        } catch {
          // Ignore individual socket send errors; disconnect handler will clean up
        }
      }
    }
    return sentCount;
  }

  getRoomCount() {
    return this.rooms.size;
  }

  getRoomConnectionCount(docId) {
    return this.rooms.get(docId)?.size ?? 0;
  }
}
