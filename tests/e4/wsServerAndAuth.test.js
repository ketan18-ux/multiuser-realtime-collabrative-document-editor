import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { createTestContext, registerAndLogin, getSessionCookie } from '../backend/helpers.js';
import {
  createCollaborationWsServer,
  MESSAGE_TYPES,
  encodeMessage,
  decodeMessage,
} from '../../server/src/engines/e4/index.js';

/**
 * Helper opening a real `ws` client connection against the test server and collecting
 * decoded messages in order.
 */
function connectTestWs(wsUrl, { cookie = null } = {}) {
  const ws = new WebSocket(
    wsUrl,
    cookie ? { headers: { Cookie: cookie } } : undefined,
  );
  const messages = [];
  const waiters = [];

  ws.on('message', (data) => {
    const msg = decodeMessage(data);
    const matchIndex = waiters.findIndex((w) => w.predicate(msg));
    if (matchIndex >= 0) {
      const [waiter] = waiters.splice(matchIndex, 1);
      waiter.resolve(msg);
    } else {
      messages.push(msg);
    }
  });

  function waitForMessage(predicate, timeoutMs = 4000) {
    const existingIndex = messages.findIndex(predicate);
    if (existingIndex >= 0) {
      const [found] = messages.splice(existingIndex, 1);
      return Promise.resolve(found);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for WebSocket message.'));
      }, timeoutMs);
      waiters.push({
        predicate,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  }

  function waitForClose(timeoutMs = 4000) {
    if (ws.readyState === WebSocket.CLOSED) {
      return Promise.resolve({ code: 1000 });
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for WebSocket close.')), timeoutMs);
      ws.once('close', (code, reason) => {
        clearTimeout(timer);
        resolve({ code, reason: reason?.toString() || '' });
      });
    });
  }

  return { ws, messages, waitForMessage, waitForClose };
}

describe('E4 WebSocket Server, Authentication, Authorization & Persistence (Tests 1–10, 25–33)', () => {
  let ctx;
  let httpServer;
  let wsServer;
  let wsUrl;

  beforeEach(async () => {
    ctx = await createTestContext();
    httpServer = http.createServer(ctx.app);
    wsServer = createCollaborationWsServer({
      httpServer,
      app: ctx.app,
      serverId: 'local',
    });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();
    wsUrl = `ws://127.0.0.1:${port}/ws`;
  });

  afterEach(async () => {
    await wsServer?.close();
    await new Promise((resolve) => httpServer?.close(resolve));
    await ctx?.db.close();
  });

  it('1, 3 & 4. authenticates valid cookie sessions and rejects unauthenticated or revoked/expired sessions with 4401', async () => {
    // 3. Unauthenticated connection is rejected with 4401
    const unauth = connectTestWs(wsUrl);
    const errMsg = await unauth.waitForMessage((m) => m.type === MESSAGE_TYPES.ERROR);
    expect(errMsg.payload.code).toBe('UNAUTHENTICATED');
    const closeInfo = await unauth.waitForClose();
    expect(closeInfo.code).toBe(4401);

    // 1. Authenticated connection succeeds
    const alice = await registerAndLogin(ctx.app, { name: 'Alice' });
    const loginRes = await alice.agent
      .post('/api/auth/login')
      .send({ email: alice.email, password: alice.password });
    const cookie = getSessionCookie(loginRes).split(';')[0];

    const client = connectTestWs(wsUrl, { cookie });
    const statusMsg = await client.waitForMessage(
      (m) => m.type === MESSAGE_TYPES.CONNECTION_STATUS && m.payload.status === 'connected',
    );
    expect(statusMsg.payload.serverId).toBe('local');

    // 4. Revoke session (logout) -> subsequent sensitive request is rejected with SESSION_EXPIRED (4401)
    await alice.agent.post('/api/auth/logout').set('Cookie', cookie);
    const docRes = await registerAndLogin(ctx.app, { name: 'Owner2' });
    const doc = (await docRes.agent.post('/api/documents').send({ title: 'Doc' })).body.document;

    client.ws.send(
      encodeMessage(MESSAGE_TYPES.JOIN_DOCUMENT, {
        docId: doc.id,
        payload: { serverId: 'local' },
      }),
    );
    const expiredErr = await client.waitForMessage((m) => m.type === MESSAGE_TYPES.ERROR);
    expect(expiredErr.payload.code).toBe('SESSION_EXPIRED');
    const expiredClose = await client.waitForClose();
    expect(expiredClose.code).toBe(4401);
  });

  it('9, 10, 25, 26, 27, 28 & 29. enforces document authorization, persists valid operations, deduplicates, and forbids writes from view-only members', async () => {
    const alice = await registerAndLogin(ctx.app, { name: 'Alice Owner' });
    const bob = await registerAndLogin(ctx.app, { name: 'Bob Viewer' });
    const mallory = await registerAndLogin(ctx.app, { name: 'Mallory Stranger' });

    const aliceCookie = getSessionCookie(
      await alice.agent.post('/api/auth/login').send({ email: alice.email, password: alice.password }),
    ).split(';')[0];
    const bobCookie = getSessionCookie(
      await bob.agent.post('/api/auth/login').send({ email: bob.email, password: bob.password }),
    ).split(';')[0];
    const malloryCookie = getSessionCookie(
      await mallory.agent.post('/api/auth/login').send({ email: mallory.email, password: mallory.password }),
    ).split(';')[0];

    const doc = (await alice.agent.post('/api/documents').send({ title: 'Team Spec' })).body.document;
    // Grant Bob 'view' permission
    await ctx.db.members.add({
      id: randomUUID(),
      documentId: doc.id,
      userId: bob.user.id,
      permissionLevel: 'view',
    });

    // 10. Mallory (not owner or member) cannot join the document room
    const malloryWs = connectTestWs(wsUrl, { cookie: malloryCookie });
    await malloryWs.waitForMessage((m) => m.type === MESSAGE_TYPES.CONNECTION_STATUS);
    malloryWs.ws.send(
      encodeMessage(MESSAGE_TYPES.JOIN_DOCUMENT, { docId: doc.id, msgId: 'm-join' }),
    );
    const forbiddenJoin = await malloryWs.waitForMessage((m) => m.type === MESSAGE_TYPES.ERROR);
    expect(forbiddenJoin.payload.code).toBe('FORBIDDEN');
    malloryWs.ws.close();

    // 9. Alice (owner) and Bob (view) both join the room
    const aliceWs = connectTestWs(wsUrl, { cookie: aliceCookie });
    const bobWs = connectTestWs(wsUrl, { cookie: bobCookie });
    await aliceWs.waitForMessage((m) => m.type === MESSAGE_TYPES.CONNECTION_STATUS);
    await bobWs.waitForMessage((m) => m.type === MESSAGE_TYPES.CONNECTION_STATUS);

    aliceWs.ws.send(encodeMessage(MESSAGE_TYPES.JOIN_DOCUMENT, { docId: doc.id }));
    await aliceWs.waitForMessage(
      (m) => m.type === MESSAGE_TYPES.CONNECTION_STATUS && m.payload.status === 'joined',
    );

    bobWs.ws.send(encodeMessage(MESSAGE_TYPES.JOIN_DOCUMENT, { docId: doc.id }));
    const bobJoined = await bobWs.waitForMessage(
      (m) => m.type === MESSAGE_TYPES.CONNECTION_STATUS && m.payload.status === 'joined',
    );
    expect(bobJoined.payload.permission).toBe('view');

    // 25, 27, 29. Alice transmits an operation -> persisted in DB -> ACK returned -> broadcast to Bob
    const op1 = {
      id: { site: 'aliceSite', seq: 1 },
      ts: 1,
      kind: 'ins',
      ref: null,
      ch: 'A',
    };
    aliceWs.ws.send(
      encodeMessage(MESSAGE_TYPES.DELTA, {
        docId: doc.id,
        msgId: 'delta-alice-1',
        payload: { siteId: 'aliceSite', ops: [op1] },
      }),
    );

    const ack1 = await aliceWs.waitForMessage((m) => m.type === MESSAGE_TYPES.ACK);
    expect(ack1.payload).toMatchObject({
      forMsgId: 'delta-alice-1',
      accepted: 1,
      duplicates: 0,
      vvAfter: { aliceSite: 1 },
    });

    const bobRelayed = await bobWs.waitForMessage((m) => m.type === MESSAGE_TYPES.DELTA);
    expect(bobRelayed.payload.ops).toEqual([op1]);

    // 28. Alice re-sends the exact same operation -> deduplicated by server (accepted: 0, duplicates: 1)
    aliceWs.ws.send(
      encodeMessage(MESSAGE_TYPES.DELTA, {
        docId: doc.id,
        msgId: 'delta-alice-dup',
        payload: { siteId: 'aliceSite', ops: [op1] },
      }),
    );
    const ackDup = await aliceWs.waitForMessage(
      (m) => m.type === MESSAGE_TYPES.ACK && m.payload.forMsgId === 'delta-alice-dup',
    );
    expect(ackDup.payload.accepted).toBe(0);
    expect(ackDup.payload.duplicates).toBe(1);

    // 26. Bob (view-only) attempts to submit a DELTA -> rejected with FORBIDDEN
    bobWs.ws.send(
      encodeMessage(MESSAGE_TYPES.DELTA, {
        docId: doc.id,
        msgId: 'bob-illegal-write',
        payload: {
          siteId: 'bobSite',
          ops: [{ id: { site: 'bobSite', seq: 1 }, ts: 2, kind: 'ins', ref: null, ch: 'X' }],
        },
      }),
    );
    const bobForbidden = await bobWs.waitForMessage((m) => m.type === MESSAGE_TYPES.ERROR);
    expect(bobForbidden.payload.code).toBe('FORBIDDEN');

    // Database contains only Alice's single operation
    const storedOps = await ctx.db.ops.listForDocument(doc.id);
    expect(storedOps).toHaveLength(1);

    aliceWs.ws.close();
    bobWs.ws.close();
  });
});
