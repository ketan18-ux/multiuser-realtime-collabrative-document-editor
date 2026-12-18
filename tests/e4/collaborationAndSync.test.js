import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { openDB } from 'idb';
import { createTestContext, registerAndLogin, getSessionCookie } from '../backend/helpers.js';
import { createCollaborationWsServer } from '../../server/src/engines/e4/index.js';
import { RgaEngine, verifyReplicaConvergence } from '../../server/src/engines/e3/index.js';
import { E2Engine } from '../../client/src/engines/e2/index.js';
import { E4ClientEngine, E4_EVENTS } from '../../client/src/engines/e4/index.js';
import { DB_VERSION, upgradeSchema } from '../../client/src/storage/indexedDB.js';

/**
 * Each simulated browser gets its own IndexedDB database (as real browsers do),
 * so two clients in one test process never share an operation queue.
 */
function isolatedDbProvider(name) {
  let promise = null;
  return () => {
    if (!promise) {
      promise = openDB(name, DB_VERSION, {
        upgrade(db, oldVersion) {
          upgradeSchema(db, oldVersion);
        },
      });
    }
    return promise;
  };
}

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

describe('E4 Multi-Client Real-Time Collaboration, Remote Operations & Sync (Tests 34–47)', () => {
  let localCtx;
  let localHttp;
  let localWsServer;
  let localWsUrl;

  let cloudCtx;
  let cloudHttp;
  let cloudWsServer;
  let cloudWsUrl;

  beforeEach(async () => {
    // Start Local Server (SQLite instance 1)
    localCtx = await createTestContext();
    localHttp = http.createServer(localCtx.app);
    localWsServer = createCollaborationWsServer({
      httpServer: localHttp,
      app: localCtx.app,
      serverId: 'local',
    });
    await new Promise((resolve) => localHttp.listen(0, '127.0.0.1', resolve));
    localWsUrl = `ws://127.0.0.1:${localHttp.address().port}/ws`;

    // Start Cloud Server (independent SQLite instance 2 sharing JWT secret)
    cloudCtx = await createTestContext({
      auth: localCtx.config.auth,
    });
    cloudHttp = http.createServer(cloudCtx.app);
    cloudWsServer = createCollaborationWsServer({
      httpServer: cloudHttp,
      app: cloudCtx.app,
      serverId: 'cloud',
    });
    await new Promise((resolve) => cloudHttp.listen(0, '127.0.0.1', resolve));
    cloudWsUrl = `ws://127.0.0.1:${cloudHttp.address().port}/ws`;
  });

  afterEach(async () => {
    await localWsServer?.close();
    await cloudWsServer?.close();
    await new Promise((resolve) => localHttp?.close(resolve));
    await new Promise((resolve) => cloudHttp?.close(resolve));
    await localCtx?.db.close();
    await cloudCtx?.db.close();
  });

  it('34–40. relays remote operations, integrates concurrent and out-of-order edits via E3, updates editor text, and converges across multiple clients', async () => {
    const alice = await registerAndLogin(localCtx.app, { name: 'Alice' });
    const bob = await registerAndLogin(localCtx.app, { name: 'Bob' });

    const aliceCookie = getSessionCookie(
      await alice.agent.post('/api/auth/login').send({ email: alice.email, password: alice.password }),
    ).split(';')[0];
    const bobCookie = getSessionCookie(
      await bob.agent.post('/api/auth/login').send({ email: bob.email, password: bob.password }),
    ).split(';')[0];

    const doc = (await alice.agent.post('/api/documents').send({ title: 'Live Collab' })).body.document;
    await localCtx.db.members.add({
      id: randomUUID(),
      documentId: doc.id,
      userId: bob.user.id,
      permissionLevel: 'edit',
    });

    const e3Alice = new RgaEngine({ docId: doc.id, siteId: 'siteAlice' });
    const e2Alice = new E2Engine({
      userId: alice.user.id,
      dbProvider: isolatedDbProvider(`collab-test-alice-${randomUUID()}`),
    });
    let aliceEditorText = '';

    const e4Alice = new E4ClientEngine({
      docId: doc.id,
      rgaEngine: e3Alice,
      e2Engine: e2Alice,
      userId: alice.user.id,
      localWsUrl,
      wsFactory: (url) => new WebSocket(url, { headers: { Cookie: aliceCookie } }),
    });
    e4Alice.on(E4_EVENTS.REMOTE_OPERATIONS_APPLIED, (evt) => {
      aliceEditorText = evt.text;
    });

    const e3Bob = new RgaEngine({ docId: doc.id, siteId: 'siteBob' });
    const e2Bob = new E2Engine({
      userId: bob.user.id,
      dbProvider: isolatedDbProvider(`collab-test-bob-${randomUUID()}`),
    });
    let bobEditorText = '';

    const e4Bob = new E4ClientEngine({
      docId: doc.id,
      rgaEngine: e3Bob,
      e2Engine: e2Bob,
      userId: bob.user.id,
      localWsUrl,
      wsFactory: (url) => new WebSocket(url, { headers: { Cookie: bobCookie } }),
    });
    e4Bob.on(E4_EVENTS.REMOTE_OPERATIONS_APPLIED, (evt) => {
      bobEditorText = evt.text;
    });

    // Connect both Alice and Bob and wait for initial SYNC_COMPLETED
    const aliceSynced = waitForEvent(e4Alice, E4_EVENTS.SYNC_COMPLETED);
    const bobSynced = waitForEvent(e4Bob, E4_EVENTS.SYNC_COMPLETED);
    await e4Alice.connect();
    await e4Bob.connect();
    await Promise.all([aliceSynced, bobSynced]);

    // 34, 35, 36. Alice types "Hello World" -> transmitted -> broadcast to Bob -> applied via E3
    const bobReceivedFirst = waitForEvent(
      e4Bob,
      E4_EVENTS.REMOTE_OPERATIONS_APPLIED,
      () => e3Bob.getText() === 'Hello World',
    );
    await e4Alice.handleLocalInsert(0, 'Hello World');
    await bobReceivedFirst;
    expect(bobEditorText).toBe('Hello World');
    expect(e3Bob.getText()).toBe('Hello World');

    // 38 & 40. Concurrent edits: Alice inserts "Dear " at index 6, Bob appends "!" at index 11
    const aliceSeesBob = waitForEvent(
      e4Alice,
      E4_EVENTS.REMOTE_OPERATIONS_APPLIED,
      () => e3Alice.getText() === 'Hello Dear World!',
    );
    const bobSeesAlice = waitForEvent(
      e4Bob,
      E4_EVENTS.REMOTE_OPERATIONS_APPLIED,
      () => e3Bob.getText() === 'Hello Dear World!',
    );

    await Promise.all([
      e4Alice.handleLocalInsert(6, 'Dear '),
      e4Bob.handleLocalInsert(11, '!'),
    ]);

    await Promise.all([aliceSeesBob, bobSeesAlice]);

    const convergence = verifyReplicaConvergence([e3Alice, e3Bob]);
    expect(convergence.converged).toBe(true);
    expect(aliceEditorText).toBe('Hello Dear World!');
    expect(bobEditorText).toBe('Hello Dear World!');

    // Explicitly verify convergence via E4 DIGEST frame against the server's E3 Document Store
    const aliceDigestVerified = waitForEvent(e4Alice, E4_EVENTS.CONVERGENCE_VERIFIED);
    expect(e4Alice.verifyConvergence()).toBe(true);
    const digestEvt = await aliceDigestVerified;
    expect(digestEvt.converged).toBe(true);
    expect(digestEvt.localDigest).toBe(digestEvt.serverDigest);

    await e4Alice.shutdown();
    await e4Bob.shutdown();
  });

  it('41–47. performs initial synchronization, preserves local unsynchronized edits without snapshot overwrite, and reconciles across Local and Cloud servers on endpoint switch', async () => {
    const alice = await registerAndLogin(localCtx.app, { name: 'Alice Hybrid' });
    const aliceCookie = getSessionCookie(
      await alice.agent.post('/api/auth/login').send({ email: alice.email, password: alice.password }),
    ).split(';')[0];

    const doc = (await alice.agent.post('/api/documents').send({ title: 'Hybrid Doc' })).body.document;

    // Seed the same user, session, and document ID on the Cloud server (simulating an independent cloud DB)
    const localUserRow = await localCtx.db.users.findByEmail(alice.email, {
      includePasswordHash: true,
    });
    await cloudCtx.db.users.create({
      id: localUserRow.id,
      name: localUserRow.name,
      email: localUserRow.email,
      passwordHash: localUserRow.passwordHash,
    });
    const { session } = await localCtx.app.locals.services.auth.authenticateCookieHeader(aliceCookie);
    await cloudCtx.db.sessions.create({
      id: session.id,
      userId: session.userId,
      expiresAt: session.expiresAt,
    });
    await cloudCtx.db.documents.create({
      id: doc.id,
      ownerId: alice.user.id,
      title: doc.title,
      content: '',
    });

    // Pre-populate Local Server with "ServerPrefix " from another collaborator ('sitePeer')
    const peerEngine = new RgaEngine({ docId: doc.id, siteId: 'sitePeer' });
    const peerOps = peerEngine.localInsert(0, 'ServerPrefix ');
    await localWsServer.e3Store.applyAndPersistDelta(
      doc.id,
      { ops: peerOps },
      { userId: alice.user.id, server: 'local' },
    );

    // 45 & 46. Client creates local offline edits ("LocalEdit") BEFORE connecting to the server
    const clientE3 = new RgaEngine({ docId: doc.id, siteId: 'siteClient' });
    const clientE2 = new E2Engine({ userId: alice.user.id });
    const offlineOps = clientE3.localInsert(0, 'LocalEdit');
    await clientE2.persistOperations(doc.id, offlineOps, { userId: alice.user.id });

    const clientE4 = new E4ClientEngine({
      docId: doc.id,
      rgaEngine: clientE3,
      e2Engine: clientE2,
      userId: alice.user.id,
      localWsUrl,
      cloudWsUrl,
      wsFactory: (url) => new WebSocket(url, { headers: { Cookie: aliceCookie } }),
    });

    // Connect to Local Server -> SYNC_REQ merges "ServerPrefix " with "LocalEdit" AND drains "LocalEdit" to Local Server!
    const localAcked = waitForEvent(
      clientE4,
      E4_EVENTS.ACK_RECEIVED,
      (evt) => evt.serverId === 'local' && evt.pendingCount === 0,
    );
    await clientE4.connect();
    await localAcked;

    // Both client and Local Server now have all 22 operations (13 from sitePeer + 9 from siteClient)
    expect(clientE3.getText()).toContain('ServerPrefix ');
    expect(clientE3.getText()).toContain('LocalEdit');
    const localReconstructed = await localWsServer.e3Store.reconstructDocument(doc.id);
    expect(localReconstructed.text).toBe(clientE3.getText());

    // Meanwhile, Cloud Server still has 0 operations!
    // 47. Switch endpoint from Local to Cloud -> E4 connects to Cloud, sees Cloud VV is empty,
    // and drains all 22 operations (which are still pending for 'cloud' in E2!) to Cloud Server!
    const cloudAcked = waitForEvent(
      clientE4,
      E4_EVENTS.ACK_RECEIVED,
      (evt) => evt.serverId === 'cloud' && evt.pendingCount === 0,
    );
    await clientE4.switchEndpoint('cloud');
    await cloudAcked;

    const cloudReconstructed = await cloudWsServer.e3Store.reconstructDocument(doc.id);
    expect(cloudReconstructed.text).toBe(clientE3.getText());
    expect(cloudReconstructed.versionVector).toEqual({
      siteClient: 9,
      sitePeer: 13,
    });

    await clientE4.shutdown();
  });
});
