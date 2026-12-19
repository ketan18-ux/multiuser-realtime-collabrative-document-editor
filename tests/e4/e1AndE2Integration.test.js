import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import WebSocket from 'ws';
import { createTestContext, registerAndLogin, getSessionCookie } from '../backend/helpers.js';
import { createCollaborationWsServer } from '../../server/src/engines/e4/index.js';
import { RgaEngine } from '../../server/src/engines/e3/index.js';
import { E2Engine } from '../../client/src/engines/e2/index.js';
import { E1Engine, NETWORK_QUALITY } from '../../client/src/engines/e1/index.js';
import {
  E4ClientEngine,
  E4_EVENTS,
  CONNECTION_STATES,
  ReconnectionManager,
  computeReconnectDelayMs,
} from '../../client/src/engines/e4/index.js';

function waitForEvent(emitter, eventName, predicate = () => true, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      reject(new Error(`Timed out waiting for E4 event "${eventName}".`));
    }, timeoutMs);
    const unsub = emitter.on(eventName, (payload) => {
      if (predicate(payload)) {
        clearTimeout(timer);
        unsub();
        resolve(payload);
      }
    });
  });
}

describe('E4 Reconnection, E1 Adaptive Modes & E2 Queue Integration (Tests 5–8, 30–33, 48–58)', () => {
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
    wsUrl = `ws://127.0.0.1:${httpServer.address().port}/ws`;
  });

  afterEach(async () => {
    await wsServer?.close();
    await new Promise((resolve) => httpServer?.close(resolve));
    await ctx?.db.close();
  });

  it('7 & 8. computes exponential reconnect backoff, prevents duplicate reconnect timers, and resets on connect', () => {
    expect([1, 2, 3, 4, 5, 6, 8].map((a) => computeReconnectDelayMs(a))).toEqual([
      500,
      1000,
      2000,
      4000,
      8000,
      15000,
      15000,
    ]);

    const timers = [];
    const manager = new ReconnectionManager({
      setTimer: (fn, ms) => {
        const id = timers.length + 1;
        timers.push({ id, fn, ms });
        return id;
      },
      clearTimer: () => {},
    });

    const first = manager.schedule(() => {});
    expect(first).toEqual({ attempt: 1, delayMs: 500, alreadyScheduled: false });

    const duplicate = manager.schedule(() => {});
    expect(duplicate).toEqual({ attempt: 1, delayMs: 500, alreadyScheduled: true });
    expect(timers).toHaveLength(1);

    manager.reset();
    expect(manager.attempt).toBe(0);
    expect(manager.hasActiveTimer()).toBe(false);
  });

  it('48, 49, 50, 51, 53, 54 & 55. respects E1 Good/Low/Offline modes, persists in E2 before sending, and drains queue on recovery', async () => {
    const alice = await registerAndLogin(ctx.app, { name: 'Alice Adaptive' });
    const cookie = getSessionCookie(
      await alice.agent.post('/api/auth/login').send({ email: alice.email, password: alice.password }),
    ).split(';')[0];
    const doc = (await alice.agent.post('/api/documents').send({ title: 'Adaptive Doc' })).body.document;

    const e3 = new RgaEngine({ docId: doc.id, siteId: 'siteAdaptive' });
    const e2 = new E2Engine({ userId: alice.user.id });
    const e1 = new E1Engine({
      e2Engine: e2,
      initialClassification: NETWORK_QUALITY.GOOD,
      cloudServerUrl: null,
    });

    const e4 = new E4ClientEngine({
      docId: doc.id,
      rgaEngine: e3,
      e2Engine: e2,
      e1Engine: e1,
      userId: alice.user.id,
      localWsUrl: wsUrl,
      wsFactory: (url) => new WebSocket(url, { headers: { Cookie: cookie } }),
    });

    // 48. Good mode: connects and transmits operations immediately
    const synced = waitForEvent(e4, E4_EVENTS.SYNC_COMPLETED);
    await e4.connect();
    await synced;

    const ack1 = waitForEvent(e4, E4_EVENTS.ACK_RECEIVED, (e) => e.pendingCount === 0);
    await e4.handleLocalInsert(0, 'Online');
    await ack1;
    expect(await e2.getPendingCount(doc.id, 'local')).toBe(0);

    // 50. E1 transitions to Offline -> E4 closes socket and switches to OFFLINE (Local Queue Only)
    await e1.handleBrowserOfflineEvent();
    expect(e4.getStatus().connectionState).toBe(CONNECTION_STATES.OFFLINE);

    // Edits made while offline are persisted in E2 and NOT lost
    const offlineSend = await e4.handleLocalInsert(6, ' + Queued');
    expect(offlineSend).toHaveLength(9);
    expect(await e2.getPendingCount(doc.id, 'local')).toBe(9);

    // 49 & 51. E1 recovers to Low connectivity (Delta mode) -> E4 automatically reconnects,
    // runs SYNC_REQ/SYNC_RESP, and drains the 9 pending operations from E2!
    const recoveredAck = waitForEvent(
      e4,
      E4_EVENTS.ACK_RECEIVED,
      (e) => e.pendingCount === 0 && e.vvAfter.siteAdaptive === 15,
    );
    await e1.recordSample('local', { rttMs: 350, downlinkMbps: 0.6 });
    await e1.recordSample('local', { rttMs: 340, downlinkMbps: 0.7 });
    await recoveredAck;

    expect(await e2.getPendingCount(doc.id, 'local')).toBe(0);
    const serverDoc = await wsServer.e3Store.reconstructDocument(doc.id);
    expect(serverDoc.text).toBe('Online + Queued');

    await e4.shutdown();
  });

  it('5, 6, 32, 33, 56, 57 & 58. handles unexpected server disconnect mid-flight, retains unacknowledged ops in E2, and recovers with zero operation loss on reconnect', async () => {
    const alice = await registerAndLogin(ctx.app, { name: 'Alice Reconnect' });
    const cookie = getSessionCookie(
      await alice.agent.post('/api/auth/login').send({ email: alice.email, password: alice.password }),
    ).split(';')[0];
    const doc = (await alice.agent.post('/api/documents').send({ title: 'Reconnect Doc' })).body.document;

    const e3 = new RgaEngine({ docId: doc.id, siteId: 'siteReconn' });
    const e2 = new E2Engine({ userId: alice.user.id });

    let reconnectTrigger = null;
    const e4 = new E4ClientEngine({
      docId: doc.id,
      rgaEngine: e3,
      e2Engine: e2,
      userId: alice.user.id,
      localWsUrl: wsUrl,
      wsFactory: (url) => new WebSocket(url, { headers: { Cookie: cookie } }),
      setTimer: (fn) => {
        reconnectTrigger = fn;
        return 1;
      },
      clearTimer: () => {
        reconnectTrigger = null;
      },
    });

    const initialSync = waitForEvent(e4, E4_EVENTS.SYNC_COMPLETED);
    await e4.connect();
    await initialSync;

    // Simulate server terminating all active client connections unexpectedly
    const reconnectingState = waitForEvent(
      e4,
      E4_EVENTS.CONNECTION_STATE_CHANGED,
      (e) => e.connectionState === CONNECTION_STATES.RECONNECTING,
    );
    for (const client of wsServer.wss.clients) {
      client.terminate();
    }
    await reconnectingState;

    // While disconnected/reconnecting, user types "Survives Disconnect"
    await e4.handleLocalInsert(0, 'Survives Disconnect');
    expect(await e2.getPendingCount(doc.id, 'local')).toBe(19);
    expect(reconnectTrigger).toBeTypeOf('function');

    // Trigger the scheduled reconnect timer -> reconnects, syncs, and drains all 19 operations!
    const drainedAck = waitForEvent(
      e4,
      E4_EVENTS.ACK_RECEIVED,
      (e) => e.pendingCount === 0 && e.vvAfter.siteReconn === 19,
    );
    await reconnectTrigger();
    await drainedAck;

    expect(await e2.getPendingCount(doc.id, 'local')).toBe(0);
    const serverState = await wsServer.e3Store.reconstructDocument(doc.id);
    expect(serverState.text).toBe('Survives Disconnect');

    await e4.shutdown();
  });
});
