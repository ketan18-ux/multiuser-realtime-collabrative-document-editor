import { describe, it, expect } from 'vitest';
import {
  MESSAGE_TYPES,
  WS_ERROR_CODES,
  ProtocolError,
  encodeMessage,
  decodeMessage,
  RoomManager,
} from '../../server/src/engines/e4/index.js';

describe('E4 Message Protocol & Room Management (Tests 9–24)', () => {
  it('15–21. encodes and decodes JOIN_DOCUMENT, LEAVE_DOCUMENT, DELTA, SYNC_REQ, SYNC_RESP, ACK, ERROR, and PRESENCE', () => {
    const docId = '11111111-1111-4111-8111-111111111111';

    const joinMsg = decodeMessage(
      encodeMessage(MESSAGE_TYPES.JOIN_DOCUMENT, {
        docId,
        msgId: 'join-1',
        payload: { serverId: 'local' },
      }),
    );
    expect(joinMsg).toEqual({
      v: 1,
      type: 'JOIN_DOCUMENT',
      docId,
      msgId: 'join-1',
      payload: { serverId: 'local' },
    });

    const leaveMsg = decodeMessage(
      encodeMessage(MESSAGE_TYPES.LEAVE_DOCUMENT, { docId, msgId: 'leave-1' }),
    );
    expect(leaveMsg.type).toBe('LEAVE_DOCUMENT');

    const sampleOp = {
      id: { site: 'siteA', seq: 1 },
      ts: 1,
      kind: 'ins',
      ref: null,
      ch: 'X',
    };
    const deltaMsg = decodeMessage(
      encodeMessage(MESSAGE_TYPES.DELTA, {
        docId,
        msgId: 'delta-1',
        payload: { siteId: 'siteA', ops: [sampleOp] },
      }),
    );
    expect(deltaMsg.payload.ops).toEqual([sampleOp]);

    const syncReqMsg = decodeMessage(
      encodeMessage(MESSAGE_TYPES.SYNC_REQ, {
        docId,
        msgId: 'sreq-1',
        payload: { vv: { siteA: 4 }, serverId: 'local' },
      }),
    );
    expect(syncReqMsg.payload.vv).toEqual({ siteA: 4 });

    const syncRespMsg = decodeMessage(
      encodeMessage(MESSAGE_TYPES.SYNC_RESP, {
        docId,
        msgId: 'sresp-1',
        payload: { ops: [sampleOp], serverVV: { siteA: 1 }, fullText: 'X' },
      }),
    );
    expect(syncRespMsg.payload).toEqual({
      ops: [sampleOp],
      serverVV: { siteA: 1 },
      fullText: 'X',
    });

    const ackMsg = decodeMessage(
      encodeMessage(MESSAGE_TYPES.ACK, {
        docId,
        msgId: 'ack-1',
        payload: {
          forMsgId: 'delta-1',
          acceptedOps: [{ site: 'siteA', seq: 1 }],
          vvAfter: { siteA: 1 },
          accepted: 1,
          duplicates: 0,
        },
      }),
    );
    expect(ackMsg.payload.forMsgId).toBe('delta-1');
    expect(ackMsg.payload.accepted).toBe(1);

    const errMsg = decodeMessage(
      encodeMessage(MESSAGE_TYPES.ERROR, {
        docId,
        msgId: 'err-1',
        payload: { code: WS_ERROR_CODES.FORBIDDEN, message: 'Access denied', forMsgId: 'join-1' },
      }),
    );
    expect(errMsg.payload).toEqual({
      code: 'FORBIDDEN',
      message: 'Access denied',
      forMsgId: 'join-1',
    });

    const digestMsg = decodeMessage(
      encodeMessage(MESSAGE_TYPES.DIGEST, {
        docId,
        msgId: 'digest-1',
        payload: { digest: 'a'.repeat(64), vv: { siteA: 1 }, opCount: 1, converged: true },
      }),
    );
    expect(digestMsg.payload).toEqual({
      digest: 'a'.repeat(64),
      vv: { siteA: 1 },
      opCount: 1,
      converged: true,
    });
  });

  it('22, 23 & 24. rejects malformed JSON, invalid message types, unsupported protocol versions, and invalid operations', () => {
    expect(() => decodeMessage('{broken json')).toThrow(ProtocolError);

    expect(() =>
      decodeMessage(
        JSON.stringify({
          v: 2,
          type: 'JOIN_DOCUMENT',
          docId: 'doc-1',
          msgId: 'm1',
          payload: {},
        }),
      ),
    ).toThrow(/Unsupported protocol version/);

    expect(() =>
      decodeMessage(
        JSON.stringify({
          v: 1,
          type: 'UNKNOWN_TYPE',
          docId: 'doc-1',
          msgId: 'm2',
          payload: {},
        }),
      ),
    ).toThrow(/Unsupported message type/);

    expect(() =>
      encodeMessage(MESSAGE_TYPES.DELTA, {
        docId: 'doc-1',
        payload: {
          ops: [{ id: { site: 'a', seq: 0 }, ts: 1, kind: 'ins', ch: 'A' }],
        },
      }),
    ).toThrow(ProtocolError);
  });

  it('9, 11, 12, 13 & 14. manages document rooms, multiple documents, multiple collaborators, and empty-room cleanup', () => {
    const rooms = new RoomManager();
    const sentToC1 = [];
    const sentToC2 = [];
    const sentToC3 = [];

    const ws1 = { readyState: 1, send: (m) => sentToC1.push(m) };
    const ws2 = { readyState: 1, send: (m) => sentToC2.push(m) };
    const ws3 = { readyState: 1, send: (m) => sentToC3.push(m) };

    const join1 = rooms.joinRoom('doc-A', {
      connectionId: 'conn-1',
      ws: ws1,
      user: { id: 'u1', name: 'Alice' },
      permission: 'owner',
    });
    expect(join1.collaborators).toEqual([{ userId: 'u1', displayName: 'Alice', status: 'online' }]);

    const join2 = rooms.joinRoom('doc-A', {
      connectionId: 'conn-2',
      ws: ws2,
      user: { id: 'u2', name: 'Bob' },
      permission: 'edit',
    });
    expect(join2.collaborators).toHaveLength(2);

    rooms.joinRoom('doc-B', {
      connectionId: 'conn-3',
      ws: ws3,
      user: { id: 'u3', name: 'Carol' },
      permission: 'owner',
    });
    expect(rooms.getRoomCount()).toBe(2);

    const delivered = rooms.broadcastToRoom('doc-A', 'hello-doc-A', {
      excludeConnectionId: 'conn-1',
    });
    expect(delivered).toBe(1);
    expect(sentToC1).toHaveLength(0);
    expect(sentToC2).toEqual(['hello-doc-A']);
    expect(sentToC3).toHaveLength(0);

    rooms.leaveRoom('doc-A', 'conn-1');
    expect(rooms.getRoomConnectionCount('doc-A')).toBe(1);
    const leaveLast = rooms.leaveRoom('doc-A', 'conn-2');
    expect(leaveLast.roomEmpty).toBe(true);
    expect(rooms.getRoomCount()).toBe(1);

    rooms.removeConnection('conn-3');
    expect(rooms.getRoomCount()).toBe(0);

    const cappedRooms = new RoomManager({ maxBufferedAmountBytes: 100 });
    const fastMsgs = [];
    const slowMsgs = [];
    cappedRooms.joinRoom('doc-cap', {
      connectionId: 'fast',
      ws: { readyState: 1, bufferedAmount: 0, send: (m) => fastMsgs.push(m) },
      user: { id: 'u1', name: 'Fast' },
      permission: 'edit',
    });
    cappedRooms.joinRoom('doc-cap', {
      connectionId: 'slow',
      ws: { readyState: 1, bufferedAmount: 5000, send: (m) => slowMsgs.push(m) },
      user: { id: 'u2', name: 'Slow' },
      permission: 'edit',
    });
    const sent = cappedRooms.broadcastToRoom('doc-cap', 'delta-frame');
    expect(sent).toBe(1);
    expect(fastMsgs).toEqual(['delta-frame']);
    expect(slowMsgs).toHaveLength(0);
  });

  it('preserves cursor coordinates in PRESENCE messages and RoomManager collaborator state', () => {
    const rooms = new RoomManager();
    rooms.joinRoom('doc-cursor', {
      connectionId: 'conn-1',
      ws: { readyState: 1, bufferedAmount: 0, send: () => {} },
      user: { id: 'u1', name: 'Alice' },
      permission: 'edit',
    });

    expect(rooms.updateCursor('doc-cursor', 'conn-1', { anchor: 4, head: 9 })).toBe(true);
    expect(rooms.getCollaborators('doc-cursor')).toEqual([
      {
        userId: 'u1',
        displayName: 'Alice',
        status: 'online',
        cursor: { anchor: 4, head: 9 },
      },
    ]);

    const decoded = decodeMessage(
      encodeMessage(MESSAGE_TYPES.PRESENCE, {
        docId: 'doc-cursor',
        msgId: 'pres-1',
        payload: {
          userId: 'u1',
          displayName: 'Alice',
          status: 'online',
          cursor: { anchor: 4, head: 9 },
          collaborators: rooms.getCollaborators('doc-cursor'),
        },
      }),
    );
    expect(decoded.payload.cursor).toEqual({ anchor: 4, head: 9 });
    expect(decoded.payload.collaborators[0].cursor).toEqual({ anchor: 4, head: 9 });
  });
});
