import { WebSocketServer } from 'ws';
import { canEditDocument, canReadDocument, ERROR_CODES } from '@collab-editor/shared/constants';
import { newId } from '../../utils/ids.js';
import { E3DocumentStore } from '../e3/e3DocumentStore.js';
import {
  MESSAGE_TYPES,
  WS_ERROR_CODES,
  MAX_WS_MESSAGE_BYTES,
  ProtocolError,
  encodeMessage,
  decodeMessage,
} from './protocol/messageProtocol.js';
import { RoomManager } from './rooms/roomManager.js';

/**
 * Attaches the E4 Real-Time Collaboration WebSocket Server to an HTTP server
 * (or runs standalone in `noServer` / test mode).
 *
 * Strictly reuses:
 *  - `authService` (`authenticateCookieHeader`, `verifyToken`) for authentication
 *  - `documentService` (`getDocument`) for ownership / `document_members` authorization
 *  - `E3DocumentStore` (`applyAndPersistDelta`, `generateCatchUpDelta`) for RGA operation
 *    validation, deduplication, SQLite/PostgreSQL persistence, and version vectors.
 */
export function createCollaborationWsServer({
  httpServer = null,
  app = null,
  db = null,
  authService = null,
  documentService = null,
  serverId = 'local',
  path = '/ws',
} = {}) {
  const resolvedDb = db || app?.locals?.db;
  const resolvedAuth = authService || app?.locals?.services?.auth;
  const resolvedDocs = documentService || app?.locals?.services?.documents;

  if (!resolvedDb || !resolvedAuth || !resolvedDocs) {
    throw new Error(
      'createCollaborationWsServer requires db, authService, and documentService (or an initialized Express app).',
    );
  }

  const e3Store = new E3DocumentStore({ db: resolvedDb, serverType: serverId });
  const roomManager = new RoomManager();
  /** @type {Set<string>} */
  const seededDocs = new Set();
  /** @type {Map<string, Set<string>>} */
  const docSeenOpKeys = new Map();

  function trackDocOps(docId, ops = []) {
    if (!docId || !Array.isArray(ops)) return [];
    let seen = docSeenOpKeys.get(docId);
    if (!seen) {
      seen = new Set();
      docSeenOpKeys.set(docId, seen);
    }
    const newlySeen = [];
    for (const op of ops) {
      const key = `${op?.id?.site}:${op?.id?.seq}`;
      if (op?.id?.site && !seen.has(key)) {
        seen.add(key);
        newlySeen.push(op);
      }
    }
    return newlySeen;
  }

  const wss = new WebSocketServer({
    ...(httpServer ? { server: httpServer, path } : { noServer: true }),
    maxPayload: MAX_WS_MESSAGE_BYTES,
  });

  function sendRaw(ws, serialized) {
    if (ws && ws.readyState === 1) {
      ws.send(serialized);
    }
  }

  function sendError(ws, code, message, { docId = null, forMsgId = null } = {}) {
    try {
      const encoded = encodeMessage(MESSAGE_TYPES.ERROR, {
        docId,
        payload: { code, message, forMsgId },
      });
      sendRaw(ws, encoded);
    } catch {
      // Ignore send errors on closing sockets
    }
  }

  /**
   * Extracts and verifies the user's JWT session from either the HTTP-only session cookie
   * (`req.headers.cookie`), `Authorization: Bearer <token>`, or `?access_token=<token>`.
   */
  async function authenticateHandshake(req) {
    const cookieHeader = req?.headers?.cookie;
    if (cookieHeader) {
      return resolvedAuth.authenticateCookieHeader(cookieHeader);
    }

    const authHeader = req?.headers?.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      return resolvedAuth.verifyToken(token);
    }

    if (req?.url) {
      const url = new URL(req.url, 'http://localhost');
      const queryToken = url.searchParams.get('access_token');
      if (queryToken) {
        return resolvedAuth.verifyToken(queryToken);
      }
    }

    const err = new Error('Authentication required.');
    err.code = ERROR_CODES.UNAUTHENTICATED;
    throw err;
  }

  /**
   * Re-verifies that the connection's session has not expired or been revoked.
   */
  async function assertActiveSession(context) {
    if (!context.session?.id) {
      throw new ProtocolError(WS_ERROR_CODES.UNAUTHENTICATED, 'Authentication required.');
    }
    const liveSession = await resolvedDb.sessions.findById(context.session.id);
    if (
      !liveSession ||
      liveSession.revokedAt ||
      new Date(liveSession.expiresAt).getTime() <= Date.now()
    ) {
      throw new ProtocolError(
        WS_ERROR_CODES.SESSION_EXPIRED,
        'Your session has expired. Please sign in again.',
      );
    }
  }

  /**
   * Verifies that `user.id` is authorized to access `docId` and returns the document with permission.
   * Uses lightweight `db.documents.findByIdForUser` when available to avoid loading all ops/members on every check.
   */
  async function verifyDocumentAccess(userId, docId, { requireEdit = false, forMsgId = null } = {}) {
    let document;
    try {
      document = resolvedDb.documents?.findByIdForUser
        ? await resolvedDb.documents.findByIdForUser(docId, userId)
        : await resolvedDocs.getDocument(userId, docId);
    } catch {
      throw new ProtocolError(
        WS_ERROR_CODES.FORBIDDEN,
        'You do not have permission to access this document.',
        { forMsgId },
      );
    }

    if (!document || !canReadDocument(document.permission)) {
      throw new ProtocolError(
        WS_ERROR_CODES.FORBIDDEN,
        'You do not have permission to access this document.',
        { forMsgId },
      );
    }

    if (requireEdit && !canEditDocument(document.permission)) {
      throw new ProtocolError(
        WS_ERROR_CODES.FORBIDDEN,
        'You have read-only access to this document.',
        { forMsgId },
      );
    }

    return document;
  }

  async function handleJoinDocument(context, envelope) {
    await assertActiveSession(context);
    const { docId, msgId } = envelope;
    const document = await verifyDocumentAccess(context.user.id, docId, {
      requireEdit: false,
      forMsgId: msgId,
    });

    const joined = roomManager.joinRoom(docId, {
      connectionId: context.connectionId,
      ws: context.ws,
      user: context.user,
      permission: document.permission,
    });

    const serverVV = await resolvedDb.versionVectors.getForDocument(docId);

    // Confirm room join to caller
    sendRaw(
      context.ws,
      encodeMessage(MESSAGE_TYPES.CONNECTION_STATUS, {
        docId,
        msgId,
        payload: {
          status: 'joined',
          permission: document.permission,
          serverId,
          serverVV,
          collaborators: joined.collaborators,
        },
      }),
    );

    // Broadcast updated presence to all room members (including caller)
    const presenceFrame = encodeMessage(MESSAGE_TYPES.PRESENCE, {
      docId,
      payload: {
        userId: context.user.id,
        displayName: context.user.name,
        status: 'online',
        collaborators: joined.collaborators,
      },
    });
    roomManager.broadcastToRoom(docId, presenceFrame);
  }

  async function handleLeaveDocument(context, envelope) {
    const { docId, msgId } = envelope;
    const result = roomManager.leaveRoom(docId, context.connectionId);

    sendRaw(
      context.ws,
      encodeMessage(MESSAGE_TYPES.CONNECTION_STATUS, {
        docId,
        msgId,
        payload: {
          status: 'left',
          serverId,
        },
      }),
    );

    if (!result.roomEmpty) {
      const presenceFrame = encodeMessage(MESSAGE_TYPES.PRESENCE, {
        docId,
        payload: {
          userId: context.user.id,
          displayName: context.user.name,
          status: 'disconnected',
          collaborators: result.collaborators,
        },
      });
      roomManager.broadcastToRoom(docId, presenceFrame);
    }
  }

  async function handleSyncRequest(context, envelope) {
    await assertActiveSession(context);
    const { docId, msgId, payload } = envelope;

    const document = await verifyDocumentAccess(context.user.id, docId, {
      requireEdit: false,
      forMsgId: msgId,
    });

    // Require either active room membership or valid document read permission
    if (!roomManager.isMemberOfRoom(docId, context.connectionId)) {
      roomManager.joinRoom(docId, {
        connectionId: context.connectionId,
        ws: context.ws,
        user: context.user,
        permission: document.permission,
      });
    }

    if (document?.content && !seededDocs.has(docId)) {
      await e3Store.ensureSeededFromContent(docId, document.content);
      seededDocs.add(docId);
    }

    const catchUp = await e3Store.generateCatchUpDelta(docId, payload.vv || {});
    trackDocOps(docId, catchUp.envelope.ops);
    sendRaw(
      context.ws,
      encodeMessage(MESSAGE_TYPES.SYNC_RESP, {
        docId,
        msgId,
        payload: {
          ops: catchUp.envelope.ops,
          serverVV: catchUp.serverVersionVector,
          ...(catchUp.fullText !== undefined ? { fullText: catchUp.fullText } : {}),
        },
      }),
    );
  }

  async function handleDelta(context, envelope) {
    const { docId, msgId, payload } = envelope;

    // Fast path: if already joined to the room, check write permission in memory (0 ms)
    const roomMember = roomManager.getMemberEntry(docId, context.connectionId);
    if (roomMember) {
      if (!canEditDocument(roomMember.permission)) {
        throw new ProtocolError(
          WS_ERROR_CODES.FORBIDDEN,
          'You have read-only access to this document.',
          { forMsgId: msgId },
        );
      }
    } else {
      await assertActiveSession(context);
      const document = await verifyDocumentAccess(context.user.id, docId, {
        requireEdit: true,
        forMsgId: msgId,
      });
      roomManager.joinRoom(docId, {
        connectionId: context.connectionId,
        ws: context.ws,
        user: context.user,
        permission: document.permission,
      });
      if (document?.content && !seededDocs.has(docId)) {
        await e3Store.ensureSeededFromContent(docId, document.content);
        seededDocs.add(docId);
      }
    }

    // 1. Identify newly accepted operations and broadcast to other room members IMMEDIATELY (< 2 ms)
    //    so concurrent browser tabs see keystrokes in real time without waiting on cloud DB latency.
    const newlyAcceptedOps = trackDocOps(docId, payload.ops);
    if (newlyAcceptedOps.length > 0 && roomManager.getRoomConnectionCount(docId) > 1) {
      const broadcastFrame = encodeMessage(MESSAGE_TYPES.DELTA, {
        docId,
        payload: {
          siteId: payload.siteId || newlyAcceptedOps[0].id.site,
          ops: newlyAcceptedOps,
        },
      });
      roomManager.broadcastToRoom(docId, broadcastFrame, {
        excludeConnectionId: context.connectionId,
      });
    }

    // 2. Persist transactionally through E3DocumentStore (SQLite / PostgreSQL adapter)
    const [, persisted] = await Promise.all([
      roomMember ? assertActiveSession(context) : Promise.resolve(),
      e3Store.applyAndPersistDelta(
        docId,
        { ops: payload.ops },
        {
          userId: context.user.id,
          server: serverId,
          mode: 'delta',
          updateSnapshot: true,
        },
      ),
    ]);

    // 3. Send ACK to sender ONLY after database persistence has succeeded
    sendRaw(
      context.ws,
      encodeMessage(MESSAGE_TYPES.ACK, {
        docId,
        payload: {
          forMsgId: msgId,
          acceptedOps: payload.ops.map((op) => ({ site: op.id.site, seq: op.id.seq })),
          vvAfter: persisted.versionVector,
          accepted: persisted.insertedCount,
          duplicates: persisted.duplicateCount,
        },
      }),
    );

    return { persisted };
  }

  async function handleIncomingFrame(context, rawData) {
    let envelope;
    try {
      envelope = decodeMessage(rawData);
    } catch (err) {
      const code = err instanceof ProtocolError ? err.code : WS_ERROR_CODES.INVALID_MESSAGE;
      sendError(context.ws, code, err.message || 'Invalid WebSocket message.', {
        forMsgId: err?.forMsgId ?? null,
      });
      return;
    }

    // Ignore duplicate message IDs from the same connection
    if (context.processedMsgIds.has(envelope.msgId)) {
      return;
    }
    context.processedMsgIds.add(envelope.msgId);
    if (context.processedMsgIds.size > 1000) {
      const oldest = context.processedMsgIds.values().next().value;
      context.processedMsgIds.delete(oldest);
    }

    try {
      switch (envelope.type) {
        case MESSAGE_TYPES.JOIN_DOCUMENT:
          await handleJoinDocument(context, envelope);
          break;
        case MESSAGE_TYPES.LEAVE_DOCUMENT:
          await handleLeaveDocument(context, envelope);
          break;
        case MESSAGE_TYPES.SYNC_REQ:
          await handleSyncRequest(context, envelope);
          break;
        case MESSAGE_TYPES.DELTA:
          await handleDelta(context, envelope);
          break;
        case MESSAGE_TYPES.DIGEST: {
          await assertActiveSession(context);
          if (!roomManager.isMemberOfRoom(envelope.docId, context.connectionId)) {
            await verifyDocumentAccess(context.user.id, envelope.docId, {
              requireEdit: false,
              forMsgId: envelope.msgId,
            });
          }
          const reconstructed = await e3Store.reconstructDocument(envelope.docId);
          const converged = envelope.payload.digest === reconstructed.digest;

          sendRaw(
            context.ws,
            encodeMessage(MESSAGE_TYPES.DIGEST, {
              docId: envelope.docId,
              msgId: envelope.msgId,
              payload: {
                digest: reconstructed.digest,
                serverVV: reconstructed.versionVector,
                converged,
                forMsgId: envelope.msgId,
              },
            }),
          );

          if (!converged) {
            const catchUp = await e3Store.generateCatchUpDelta(
              envelope.docId,
              envelope.payload.vv || {},
            );
            sendRaw(
              context.ws,
              encodeMessage(MESSAGE_TYPES.SYNC_RESP, {
                docId: envelope.docId,
                msgId: envelope.msgId,
                payload: {
                  ops: catchUp.envelope.ops,
                  serverVV: catchUp.serverVersionVector,
                  ...(catchUp.fullText !== undefined ? { fullText: catchUp.fullText } : {}),
                },
              }),
            );
          }
          break;
        }
        case MESSAGE_TYPES.PRESENCE: {
          await assertActiveSession(context);
          if (!roomManager.isMemberOfRoom(envelope.docId, context.connectionId)) {
            throw new ProtocolError(
              WS_ERROR_CODES.FORBIDDEN,
              'Must join document room before broadcasting presence.',
              { forMsgId: envelope.msgId },
            );
          }
          const collaborators = roomManager.getCollaborators(envelope.docId);
          const frame = encodeMessage(MESSAGE_TYPES.PRESENCE, {
            docId: envelope.docId,
            payload: {
              userId: context.user.id,
              displayName: context.user.name,
              status: envelope.payload.status || 'online',
              collaborators,
            },
          });
          roomManager.broadcastToRoom(envelope.docId, frame);
          break;
        }
        case MESSAGE_TYPES.PING:
          sendRaw(
            context.ws,
            encodeMessage(MESSAGE_TYPES.PONG, {
              msgId: envelope.msgId,
              payload: { t: envelope.payload.t },
            }),
          );
          break;
        default:
          sendError(
            context.ws,
            WS_ERROR_CODES.INVALID_MESSAGE,
            `Message type "${envelope.type}" cannot be handled by server.`,
            { docId: envelope.docId, forMsgId: envelope.msgId },
          );
      }
    } catch (err) {
      if (err instanceof ProtocolError) {
        sendError(context.ws, err.code, err.message, {
          docId: envelope.docId,
          forMsgId: err.forMsgId || envelope.msgId,
        });
        if (
          err.code === WS_ERROR_CODES.UNAUTHENTICATED ||
          err.code === WS_ERROR_CODES.SESSION_EXPIRED
        ) {
          context.ws.close(4401, err.code);
        }
        return;
      }
      sendError(
        context.ws,
        WS_ERROR_CODES.INTERNAL_ERROR,
        'An unexpected error occurred while processing the message.',
        { docId: envelope.docId, forMsgId: envelope.msgId },
      );
    }
  }

  wss.on('connection', async (ws, req) => {
    const connectionId = newId();
    let authResult;
    try {
      authResult = await authenticateHandshake(req);
    } catch (err) {
      const code =
        err?.code === ERROR_CODES.SESSION_EXPIRED
          ? WS_ERROR_CODES.SESSION_EXPIRED
          : WS_ERROR_CODES.UNAUTHENTICATED;
      sendError(ws, code, err?.message || 'Authentication required.');
      ws.close(4401, code);
      return;
    }

    const context = {
      connectionId,
      ws,
      user: authResult.user,
      session: authResult.session,
      processedMsgIds: new Set(),
    };

    // Notify client that the authenticated WebSocket connection is established
    sendRaw(
      ws,
      encodeMessage(MESSAGE_TYPES.CONNECTION_STATUS, {
        payload: {
          status: 'connected',
          serverId,
        },
      }),
    );

    // If the handshake URL specified `?docId=<id>`, automatically attempt room join
    if (req?.url) {
      const url = new URL(req.url, 'http://localhost');
      const initialDocId = url.searchParams.get('docId');
      if (initialDocId) {
        await handleIncomingFrame(
          context,
          encodeMessage(MESSAGE_TYPES.JOIN_DOCUMENT, {
            docId: initialDocId,
            payload: { serverId },
          }),
        );
      }
    }

    ws.on('message', (data) => {
      handleIncomingFrame(context, data);
    });

    ws.on('close', () => {
      const affectedRooms = roomManager.removeConnection(connectionId);
      for (const room of affectedRooms) {
        if (!room.roomEmpty) {
          const presenceFrame = encodeMessage(MESSAGE_TYPES.PRESENCE, {
            docId: room.docId,
            payload: {
              userId: context.user.id,
              displayName: context.user.name,
              status: 'disconnected',
              collaborators: room.collaborators,
            },
          });
          roomManager.broadcastToRoom(room.docId, presenceFrame);
        }
      }
    });

    ws.on('error', () => {
      roomManager.removeConnection(connectionId);
    });
  });

  async function broadcastDocumentUpdate(docId, document) {
    if (!docId || roomManager.getRoomConnectionCount(docId) === 0) return;
    try {
      if (Array.isArray(document?.ops) && document?.versionVector) {
        trackDocOps(docId, document.ops);
        const syncFrame = encodeMessage(MESSAGE_TYPES.SYNC_RESP, {
          docId,
          payload: {
            ops: document.ops,
            serverVV: document.versionVector,
            ...(typeof document.content === 'string' ? { fullText: document.content } : {}),
          },
        });
        roomManager.broadcastToRoom(docId, syncFrame);
        return;
      }

      if (typeof document?.content === 'string' && document.content.length > 0 && !seededDocs.has(docId)) {
        await e3Store.ensureSeededFromContent(docId, document.content);
        seededDocs.add(docId);
      }
      const catchUp = await e3Store.generateCatchUpDelta(docId, {});
      trackDocOps(docId, catchUp.envelope.ops);
      const fullText =
        typeof document?.content === 'string' ? document.content : catchUp.fullText;
      const syncFrame = encodeMessage(MESSAGE_TYPES.SYNC_RESP, {
        docId,
        payload: {
          ops: catchUp.envelope.ops,
          serverVV: catchUp.serverVersionVector,
          ...(typeof fullText === 'string' ? { fullText } : {}),
        },
      });
      roomManager.broadcastToRoom(docId, syncFrame);
    } catch {
      // Ignore broadcast errors
    }
  }

  const serverHandle = {
    wss,
    roomManager,
    e3Store,
    broadcastDocumentUpdate,
    close: () =>
      new Promise((resolve) => {
        for (const client of wss.clients) {
          try {
            client.terminate();
          } catch {
            // Ignore termination errors
          }
        }
        wss.close(() => resolve());
      }),
  };

  if (app?.locals) {
    app.locals.wsCollab = serverHandle;
  }

  return serverHandle;
}
