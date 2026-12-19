export const DEFAULT_MAX_BUFFERED_BYTES = 1024 * 1024;

export class RoomManager {
  constructor({ maxBufferedAmountBytes = DEFAULT_MAX_BUFFERED_BYTES } = {}) {
    this.maxBufferedAmountBytes = maxBufferedAmountBytes;

    this.rooms = new Map();

    this.connectionDocs = new Map();
  }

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
      cursor: null,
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

  isMemberOfRoom(docId, connectionId) {
    return this.rooms.get(docId)?.has(connectionId) ?? false;
  }

  getMemberEntry(docId, connectionId) {
    return this.rooms.get(docId)?.get(connectionId) ?? null;
  }

  updateCursor(docId, connectionId, cursor) {
    const entry = this.getMemberEntry(docId, connectionId);
    if (!entry) return false;
    entry.cursor = cursor ?? null;
    return true;
  }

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
          ...(entry.cursor ? { cursor: entry.cursor } : {}),
        });
      }
    }
    return Array.from(byUserId.values());
  }

  broadcastToRoom(docId, serializedMessage, { excludeConnectionId = null } = {}) {
    const room = this.rooms.get(docId);
    if (!room) return 0;

    let sentCount = 0;
    for (const [connId, entry] of room.entries()) {
      if (excludeConnectionId && connId === excludeConnectionId) {
        continue;
      }
      if (entry.ws && entry.ws.readyState === 1) {
        if (
          typeof entry.ws.bufferedAmount === 'number' &&
          entry.ws.bufferedAmount > this.maxBufferedAmountBytes
        ) {
          continue;
        }
        try {
          entry.ws.send(serializedMessage);
          sentCount += 1;
        } catch {}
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
