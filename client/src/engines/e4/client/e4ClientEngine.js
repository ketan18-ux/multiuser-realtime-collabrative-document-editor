import { E2EventEmitter } from '../../e2/events/e2EventEmitter.js';
import { E1_EVENTS, SYNC_MODES, ENDPOINTS } from '../../e1/index.js';
import { MAX_BATCH_OPERATIONS } from '../../../../../server/src/engines/e3/operations/operationValidator.js';
import { computeDocumentDigest } from '../../../../../server/src/engines/e3/metrics/e3Metrics.js';
import {
  MESSAGE_TYPES,
  encodeMessage,
  decodeMessage,
  generateMessageId,
} from '../../../../../server/src/engines/e4/protocol/messageProtocol.js';
import { ReconnectionManager } from '../connection/reconnectionManager.js';

export const CONNECTION_STATES = Object.freeze({
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  SYNCHRONIZING: 'synchronizing',
  SYNCHRONIZED: 'synchronized',
  RECONNECTING: 'reconnecting',
  OFFLINE: 'offline',
});

export const CONNECTION_STATE_LABELS = Object.freeze({
  [CONNECTION_STATES.DISCONNECTED]: 'Disconnected',
  [CONNECTION_STATES.CONNECTING]: 'Connecting',
  [CONNECTION_STATES.CONNECTED]: 'Connected',
  [CONNECTION_STATES.SYNCHRONIZING]: 'Synchronizing',
  [CONNECTION_STATES.SYNCHRONIZED]: 'Synchronized',
  [CONNECTION_STATES.RECONNECTING]: 'Reconnecting',
  [CONNECTION_STATES.OFFLINE]: 'Offline/Local Queue Only',
});

export const E4_EVENTS = Object.freeze({
  CONNECTION_STATE_CHANGED: 'connectionStateChanged',
  REMOTE_OPERATIONS_APPLIED: 'remoteOperationsApplied',
  SYNC_COMPLETED: 'syncCompleted',
  ACK_RECEIVED: 'ackReceived',
  CONVERGENCE_VERIFIED: 'convergenceVerified',
  PRESENCE_UPDATED: 'presenceUpdated',
  PROTOCOL_ERROR: 'protocolError',
  ENDPOINT_SWITCHED: 'endpointSwitched',
});

function defaultWsUrl() {
  if (typeof window !== 'undefined' && window.location) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }
  return 'ws://localhost:4000/ws';
}

/**
 * E4 — Real-Time Collaboration Communication Engine (Client Coordinator).
 *
 * Bridges CodeMirror 6, E3 (`RgaEngine`), E2 (`E2Engine`), E1 (`E1Engine`),
 * and the local/cloud WebSocket servers.
 */
export class E4ClientEngine {
  constructor({
    docId,
    rgaEngine,
    e2Engine,
    e1Engine = null,
    userId = 'default',
    localWsUrl = defaultWsUrl(),
    cloudWsUrl = null,
    wsFactory = (url) => new WebSocket(url),
    deltaCoalesceWindowMs = 80,
    heartbeatIntervalMs = 15000,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
  }) {
    if (!docId) throw new Error('E4ClientEngine requires a docId.');
    if (!rgaEngine) throw new Error('E4ClientEngine requires an E3 rgaEngine instance.');
    if (!e2Engine) throw new Error('E4ClientEngine requires an E2 e2Engine instance.');

    this.docId = docId;
    this.rgaEngine = rgaEngine;
    this.e2Engine = e2Engine;
    this.e1Engine = e1Engine;
    this.userId = userId;
    this.endpoints = {
      local: localWsUrl,
      cloud: cloudWsUrl || localWsUrl,
    };
    this.wsFactory = wsFactory;
    this.deltaCoalesceWindowMs = deltaCoalesceWindowMs;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;

    this.emitter = new E2EventEmitter();
    this.reconnectionManager = new ReconnectionManager({
      setTimer,
      clearTimer,
    });

    this.ws = null;
    this.activeServerId = this.e1Engine?.getStatus()?.endpoint || ENDPOINTS.LOCAL;
    if (this.activeServerId === ENDPOINTS.NONE) {
      this.activeServerId = ENDPOINTS.LOCAL;
    }

    this.connectionState = CONNECTION_STATES.DISCONNECTED;
    this.joinedRoom = false;
    this.collaborators = [];
    this.permission = 'owner';
    this.pendingCount = 0;
    this.lastSyncedAt = null;
    this.lastPongAt = null;
    this.lastConvergenceResult = null;

    /** @type {Map<string, { msgId: string, serverId: string, ops: Array<object> }>} */
    this.inFlightBatches = new Map();
    this.seenMessageIds = new Set();

    this.#intentionallyClosed = false;
    this.#coalesceTimer = null;
    this.#heartbeatTimer = null;
    this.#unsubE1 = [];

    if (this.e1Engine) {
      this.#bindE1Listeners();
    }
  }

  #intentionallyClosed;
  #coalesceTimer;
  #heartbeatTimer;
  #unsubE1;

  on(event, listener) {
    return this.emitter.on(event, listener);
  }

  off(event, listener) {
    this.emitter.off(event, listener);
  }

  getStatus() {
    return {
      docId: this.docId,
      connectionState: this.connectionState,
      connectionStateLabel:
        CONNECTION_STATE_LABELS[this.connectionState] || 'Disconnected',
      activeServerId: this.activeServerId,
      joinedRoom: this.joinedRoom,
      permission: this.permission,
      collaborators: [...this.collaborators],
      inFlightCount: this.inFlightBatches.size,
      pendingCount: this.pendingCount,
      lastSyncedAt: this.lastSyncedAt,
      reconnectAttempt: this.reconnectionManager.attempt,
    };
  }

  #setConnectionState(nextState) {
    if (this.connectionState === nextState) return;
    const previousState = this.connectionState;
    this.connectionState = nextState;
    this.emitter.emit(E4_EVENTS.CONNECTION_STATE_CHANGED, {
      docId: this.docId,
      previousState,
      connectionState: nextState,
      connectionStateLabel: CONNECTION_STATE_LABELS[nextState],
      activeServerId: this.activeServerId,
    });
  }

  #bindE1Listeners() {
    const unsubMode = this.e1Engine.on(E1_EVENTS.SYNC_MODE_CHANGED, async (evt) => {
      await this.#handleE1ModeOrEndpointChange(evt);
    });
    const unsubEndpoint = this.e1Engine.on(E1_EVENTS.ENDPOINT_CHANGED, async (evt) => {
      await this.switchEndpoint(evt.endpoint);
    });
    const unsubRecovered = this.e1Engine.on(E1_EVENTS.NETWORK_RECOVERED, async (evt) => {
      if (evt.endpoint && evt.endpoint !== ENDPOINTS.NONE) {
        this.activeServerId = evt.endpoint;
      }
      await this.connect();
    });
    this.#unsubE1.push(unsubMode, unsubEndpoint, unsubRecovered);
  }

  async #handleE1ModeOrEndpointChange(evt) {
    if (evt.mode === SYNC_MODES.QUEUE || evt.endpoint === ENDPOINTS.NONE) {
      this.#closeCurrentSocket({ intentional: true });
      this.reconnectionManager.cancel();
      this.#setConnectionState(CONNECTION_STATES.OFFLINE);
      return;
    }

    if (evt.endpoint && evt.endpoint !== ENDPOINTS.NONE && evt.endpoint !== this.activeServerId) {
      await this.switchEndpoint(evt.endpoint);
      return;
    }

    if (
      this.connectionState === CONNECTION_STATES.OFFLINE ||
      this.connectionState === CONNECTION_STATES.DISCONNECTED
    ) {
      await this.connect();
      return;
    }

    if (this.joinedRoom) {
      await this.drainPendingQueue();
    }
  }

  /**
   * Switches active communication between `'local'` and `'cloud'` server endpoints.
   */
  async switchEndpoint(targetEndpoint) {
    if (!targetEndpoint || targetEndpoint === ENDPOINTS.NONE) {
      this.#closeCurrentSocket({ intentional: true });
      this.#setConnectionState(CONNECTION_STATES.OFFLINE);
      return;
    }
    if (targetEndpoint === this.activeServerId && this.ws && this.ws.readyState === 1) {
      return;
    }

    const previousServerId = this.activeServerId;
    await this.#failInFlightBatches('Endpoint switched before acknowledgment.');
    this.#closeCurrentSocket({ intentional: true });
    this.activeServerId = targetEndpoint;

    this.emitter.emit(E4_EVENTS.ENDPOINT_SWITCHED, {
      docId: this.docId,
      previousServerId,
      activeServerId: this.activeServerId,
    });

    await this.connect();
  }

  /**
   * Opens the WebSocket connection to the selected server endpoint (`local` or `cloud`),
   * joins the document room, and requests initial synchronization (`SYNC_REQ`).
   */
  async connect() {
    if (this.e1Engine && this.#unsubE1.length === 0) {
      this.#bindE1Listeners();
    }

    if (this.e1Engine) {
      const e1State = this.e1Engine.getStatus();
      if (e1State.mode === SYNC_MODES.QUEUE || e1State.endpoint === ENDPOINTS.NONE) {
        this.#setConnectionState(CONNECTION_STATES.OFFLINE);
        return false;
      }
      if (e1State.endpoint && e1State.endpoint !== ENDPOINTS.NONE) {
        this.activeServerId = e1State.endpoint;
      }
    }

    // Prevent duplicate active connections
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
      return true;
    }

    this.#intentionallyClosed = false;
    this.reconnectionManager.cancel();

    const isReconnect = this.reconnectionManager.attempt > 0;
    this.#setConnectionState(
      isReconnect ? CONNECTION_STATES.RECONNECTING : CONNECTION_STATES.CONNECTING,
    );

    const targetUrl = this.endpoints[this.activeServerId] || this.endpoints.local;
    let socket;
    try {
      socket = this.wsFactory(targetUrl);
    } catch {
      this.#scheduleReconnect();
      return false;
    }

    this.ws = socket;
    this.joinedRoom = false;

    const addListener = (event, handler) => {
      if (typeof socket.addEventListener === 'function') {
        socket.addEventListener(event, handler);
      } else if (typeof socket.on === 'function') {
        socket.on(event, handler);
      }
    };

    addListener('open', () => {
      if (this.ws !== socket) return;
      this.reconnectionManager.reset();
      this.lastPongAt = Date.now();
      this.#startHeartbeat();
      this.#setConnectionState(CONNECTION_STATES.CONNECTED);
      this.sendJoinDocument();
    });

    addListener('message', (event) => {
      if (this.ws !== socket) return;
      const rawData = event?.data !== undefined ? event.data : event;
      this.#handleIncomingMessage(rawData);
    });

    addListener('close', (event) => {
      if (this.ws !== socket) return;
      this.#stopHeartbeat();
      this.ws = null;
      this.joinedRoom = false;
      const closeCode = typeof event === 'number' ? event : event?.code;
      this.#handleSocketDisconnect(closeCode);
    });

    addListener('error', () => {
      // Close handler will manage state transition and reconnection
    });

    return true;
  }

  /**
   * Sends `JOIN_DOCUMENT` to the connected server.
   */
  sendJoinDocument() {
    if (!this.ws || this.ws.readyState !== 1) return false;
    const frame = encodeMessage(MESSAGE_TYPES.JOIN_DOCUMENT, {
      docId: this.docId,
      payload: {
        serverId: this.activeServerId,
      },
    });
    this.ws.send(frame);
    return true;
  }

  /**
   * Sends `LEAVE_DOCUMENT` and optionally closes the connection.
   */
  leaveDocument() {
    if (this.ws && this.ws.readyState === 1 && this.joinedRoom) {
      const frame = encodeMessage(MESSAGE_TYPES.LEAVE_DOCUMENT, {
        docId: this.docId,
        payload: {},
      });
      this.ws.send(frame);
    }
    this.joinedRoom = false;
    this.collaborators = [];
  }

  /**
   * Sends `SYNC_REQ` with E3's current version vector to reconcile history with the server.
   */
  requestSync() {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.#setConnectionState(CONNECTION_STATES.SYNCHRONIZING);
    const frame = encodeMessage(MESSAGE_TYPES.SYNC_REQ, {
      docId: this.docId,
      payload: {
        vv: this.rgaEngine.getVersionVectorObject(),
        serverId: this.activeServerId,
      },
    });
    this.ws.send(frame);
    return true;
  }

  /**
   * Sends `DIGEST` containing the SHA-256 hash of E3's reconstructed text so the server
   * can verify exact replica convergence (`CONVERGENCE_VERIFIED`) or trigger catch-up sync.
   */
  verifyConvergence() {
    if (!this.ws || this.ws.readyState !== 1 || !this.joinedRoom) return false;
    const digest = computeDocumentDigest(this.rgaEngine.getText());
    const frame = encodeMessage(MESSAGE_TYPES.DIGEST, {
      docId: this.docId,
      payload: {
        digest,
        vv: this.rgaEngine.getVersionVectorObject(),
        opCount: this.rgaEngine.getOperations().length,
      },
    });
    this.ws.send(frame);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Local Operations Flow: Editor -> E3 -> E2 (Persist FIRST) -> E1 -> E4 -> Server
  // ---------------------------------------------------------------------------

  async handleLocalInsert(index, text) {
    const ops = this.rgaEngine.localInsert(index, text);
    await this.submitLocalOperations(ops);
    return ops;
  }

  async handleLocalDelete(index, count = 1) {
    const ops = this.rgaEngine.localDelete(index, count);
    await this.submitLocalOperations(ops);
    return ops;
  }

  async handleLocalChangeSet(changeSet) {
    const ops = this.rgaEngine.applyLocalChangeSet(changeSet);
    if (ops.length > 0) {
      await this.submitLocalOperations(ops);
    }
    return ops;
  }

  /**
   * Persists E3-generated operations durably in E2 FIRST, then triggers transmission
   * according to E1's adaptive synchronization mode.
   */
  async submitLocalOperations(ops = []) {
    if (!Array.isArray(ops) || ops.length === 0) return { persisted: 0, sent: false };

    // Backpressure guard (LIM-01): pause transmission if E2 in-memory fallback buffer is saturated
    if (this.e2Engine?.storage?.isMemoryBufferFull?.()) {
      return {
        persisted: 0,
        sent: false,
        backpressured: true,
        pendingCount: this.pendingCount,
      };
    }

    // 1. Write-ahead persistence in E2 IndexedDB BEFORE any network transmission
    await this.e2Engine.persistOperations(this.docId, ops, { userId: this.userId });
    this.pendingCount = await this.e2Engine.getPendingCount(this.docId, this.activeServerId);

    // 2. Check E1 network classification and synchronization mode
    const mode = this.e1Engine ? this.e1Engine.getStatus().mode : SYNC_MODES.FULL;
    if (mode === SYNC_MODES.QUEUE || this.connectionState === CONNECTION_STATES.OFFLINE) {
      this.#setConnectionState(CONNECTION_STATES.OFFLINE);
      return { persisted: ops.length, sent: false, mode: SYNC_MODES.QUEUE, pendingCount: this.pendingCount };
    }

    // 3. In Low connectivity (Delta mode) with coalescing window configured, coalesce bursts
    if (mode === SYNC_MODES.DELTA && this.deltaCoalesceWindowMs > 0) {
      this.#scheduleCoalescedDrain();
      return { persisted: ops.length, sent: false, coalesced: true, mode, pendingCount: this.pendingCount };
    }

    // 4. Otherwise drain pending queue from E2 immediately
    const drainResult = await this.drainPendingQueue();
    return {
      persisted: ops.length,
      sent: drainResult.batchesSent > 0,
      mode,
      pendingCount: this.pendingCount,
    };
  }

  #scheduleCoalescedDrain() {
    if (this.#coalesceTimer !== null) return;
    this.#coalesceTimer = this.setTimer(async () => {
      this.#coalesceTimer = null;
      await this.drainPendingQueue();
    }, this.deltaCoalesceWindowMs);
  }

  /**
   * Drains pending operations for `(this.docId, this.activeServerId)` from E2 in batches
   * of at most `MAX_BATCH_OPERATIONS` (200), marks them `sending` in E2, and transmits
   * each batch as a `DELTA` frame over WebSocket.
   */
  async drainPendingQueue({ maxBatches = 10 } = {}) {
    if (!this.ws || this.ws.readyState !== 1 || !this.joinedRoom) {
      return { batchesSent: 0, opsSent: 0 };
    }
    if (this.e1Engine) {
      const e1State = this.e1Engine.getStatus();
      if (e1State.mode === SYNC_MODES.QUEUE || e1State.endpoint === ENDPOINTS.NONE) {
        return { batchesSent: 0, opsSent: 0 };
      }
    }

    let batchesSent = 0;
    let opsSent = 0;

    while (batchesSent < maxBatches) {
      const pendingOps = await this.e2Engine.getPendingOperations(
        this.docId,
        this.activeServerId,
        {
          maxBatchSize: MAX_BATCH_OPERATIONS,
          includeSending: false,
        },
      );
      if (pendingOps.length === 0) break;

      const marked = await this.e2Engine.markOperationsSending(
        this.docId,
        pendingOps,
        this.activeServerId,
      );
      if (marked.operations.length === 0) break;

      const msgId = generateMessageId('delta');
      const serverId = this.activeServerId;
      this.inFlightBatches.set(msgId, {
        msgId,
        serverId,
        ops: marked.operations,
      });

      try {
        this.#setConnectionState(CONNECTION_STATES.SYNCHRONIZING);
        const frame = encodeMessage(MESSAGE_TYPES.DELTA, {
          docId: this.docId,
          msgId,
          payload: {
            siteId: this.rgaEngine.siteId,
            ops: marked.operations,
          },
        });
        this.ws.send(frame);
        batchesSent += 1;
        opsSent += marked.operations.length;
      } catch (err) {
        this.inFlightBatches.delete(msgId);
        await this.e2Engine.handleSendFailure(this.docId, marked.operations, serverId, {
          error: err,
          scheduleRetry: true,
        });
        break;
      }
    }

    if (batchesSent === 0 && this.inFlightBatches.size === 0 && this.joinedRoom) {
      this.#setConnectionState(CONNECTION_STATES.SYNCHRONIZED);
    }

    return { batchesSent, opsSent };
  }

  // ---------------------------------------------------------------------------
  // Incoming Message Handling (CONNECTION_STATUS, SYNC_RESP, DELTA, ACK, PRESENCE, ERROR)
  // ---------------------------------------------------------------------------

  async #handleIncomingMessage(rawData) {
    let envelope;
    try {
      envelope = decodeMessage(rawData);
    } catch (err) {
      this.emitter.emit(E4_EVENTS.PROTOCOL_ERROR, {
        docId: this.docId,
        code: err?.code || 'INVALID_MESSAGE',
        message: err?.message || 'Failed to decode incoming WebSocket message.',
      });
      return;
    }

    // Deduplicate incoming message envelopes by msgId
    if (this.seenMessageIds.has(envelope.msgId)) {
      return;
    }
    this.seenMessageIds.add(envelope.msgId);
    if (this.seenMessageIds.size > 1000) {
      const first = this.seenMessageIds.values().next().value;
      this.seenMessageIds.delete(first);
    }

    switch (envelope.type) {
      case MESSAGE_TYPES.CONNECTION_STATUS:
        await this.#onConnectionStatus(envelope);
        break;
      case MESSAGE_TYPES.SYNC_RESP:
        await this.#onSyncResponse(envelope);
        break;
      case MESSAGE_TYPES.DELTA:
        await this.#onRemoteDelta(envelope);
        break;
      case MESSAGE_TYPES.ACK:
        await this.#onAck(envelope);
        break;
      case MESSAGE_TYPES.DIGEST:
        this.#onDigest(envelope);
        break;
      case MESSAGE_TYPES.PRESENCE:
        this.#onPresence(envelope);
        break;
      case MESSAGE_TYPES.ERROR:
        await this.#onError(envelope);
        break;
      case MESSAGE_TYPES.PONG:
        this.lastPongAt = Date.now();
        break;
      case MESSAGE_TYPES.PING:
        if (this.ws && this.ws.readyState === 1) {
          this.ws.send(
            encodeMessage(MESSAGE_TYPES.PONG, {
              msgId: envelope.msgId,
              payload: { t: envelope.payload.t },
            }),
          );
        }
        break;
      default:
        break;
    }
  }

  async #onConnectionStatus(envelope) {
    const { status, permission, serverVV, collaborators } = envelope.payload;
    if (permission) {
      this.permission = permission;
    }
    if (Array.isArray(collaborators)) {
      this.collaborators = collaborators;
      this.emitter.emit(E4_EVENTS.PRESENCE_UPDATED, {
        docId: this.docId,
        collaborators: [...this.collaborators],
      });
    }
    if (status === 'joined') {
      this.joinedRoom = true;
      if (serverVV) {
        this.rgaEngine.acknowledgeServerVersionVector(this.activeServerId, serverVV);
      }
      // Immediately initiate SYNC_REQ upon joining the document room
      this.requestSync();
    } else if (status === 'left') {
      this.joinedRoom = false;
    }
  }

  /**
   * Notifies the editor about newly integrated remote operations. Must be called in the
   * SAME synchronous tick as `rgaEngine.applyOperations`, before any `await`, so the
   * editor document never lags behind the RGA (a lag lets the user type at positions
   * computed against stale text, which misplaces or drops concurrent edits).
   */
  #emitRemoteApplied(source, appliedOps) {
    if (!appliedOps || appliedOps.length === 0) return;
    this.emitter.emit(E4_EVENTS.REMOTE_OPERATIONS_APPLIED, {
      docId: this.docId,
      source,
      appliedOps,
      text: this.rgaEngine.getText(),
      versionVector: this.rgaEngine.getVersionVectorObject(),
    });
  }

  async #onSyncResponse(envelope) {
    const { ops = [], serverVV = {} } = envelope.payload;
    const serverId = this.activeServerId;

    // 1. Merge missing server operations through E3 and update the editor immediately.
    //    The CRDT is the only source of truth: server snapshot text (`fullText`) is never
    //    used to overwrite the editor, because doing so discards concurrent local edits.
    let appliedOps = [];
    if (ops.length > 0) {
      appliedOps = this.rgaEngine.applyOperations(ops, { enforceMaxBatch: false }).appliedOps;
      this.#emitRemoteApplied('sync', appliedOps);
      await this.e2Engine.persistOperations(this.docId, ops, { userId: this.userId });
    }

    // 2. Update server checkpoint in E2 and E3
    await this.e2Engine.handleAcknowledgement(this.docId, serverId, ops, serverVV);
    this.rgaEngine.acknowledgeServerVersionVector(serverId, serverVV);

    // 3. Drain any local pending operations that the server does not yet have
    await this.drainPendingQueue();
    this.pendingCount = await this.e2Engine.getPendingCount(this.docId, serverId);
    this.lastSyncedAt = new Date().toISOString();

    if (this.inFlightBatches.size === 0) {
      this.#setConnectionState(CONNECTION_STATES.SYNCHRONIZED);
    }

    this.emitter.emit(E4_EVENTS.SYNC_COMPLETED, {
      docId: this.docId,
      serverId,
      receivedOpsCount: ops.length,
      appliedOpsCount: appliedOps.length,
      serverVV,
      text: this.rgaEngine.getText(),
    });
  }

  async #onRemoteDelta(envelope) {
    const { ops = [], serverVV } = envelope.payload;
    if (ops.length === 0) return;

    const serverId = this.activeServerId;

    // 1. Apply remote operations through E3 RGA and update the editor in the same tick
    const applyRes = this.rgaEngine.applyOperations(ops, { enforceMaxBatch: false });
    this.#emitRemoteApplied('delta', applyRes.appliedOps);

    // 2. Persist remote operations in E2 and mark them acknowledged on the source server
    await this.e2Engine.persistOperations(this.docId, ops, { userId: this.userId });
    await this.e2Engine.handleAcknowledgement(this.docId, serverId, ops, serverVV || null);
    if (serverVV) {
      this.rgaEngine.acknowledgeServerVersionVector(serverId, serverVV);
    }

    // 3. If some operations are waiting for a missing ancestor, ask the server to fill the gap
    if (this.rgaEngine.holdBuffer.size > 0) {
      this.requestSync();
    }
  }

  async #onAck(envelope) {
    const { forMsgId, acceptedOps = [], vvAfter = {}, accepted = 0, duplicates = 0 } =
      envelope.payload;
    const inFlight = forMsgId ? this.inFlightBatches.get(forMsgId) : null;
    const serverId = inFlight?.serverId || this.activeServerId;
    const ackTargets = acceptedOps.length > 0 ? acceptedOps : inFlight?.ops || [];

    if (forMsgId) {
      this.inFlightBatches.delete(forMsgId);
    }

    // Forward acknowledgment to E2 so only acknowledged operations are marked synced for serverId
    const e2Ack = await this.e2Engine.handleAcknowledgement(
      this.docId,
      serverId,
      ackTargets,
      vvAfter,
    );
    this.rgaEngine.acknowledgeServerVersionVector(serverId, vvAfter);
    this.pendingCount = e2Ack.pendingCount;
    this.lastSyncedAt = new Date().toISOString();

    if (this.inFlightBatches.size === 0 && e2Ack.pendingCount === 0 && this.joinedRoom) {
      this.#setConnectionState(CONNECTION_STATES.SYNCHRONIZED);
    }

    // Persist compact client sync telemetry in IndexedDB `metrics` (FR-5.1)
    if (typeof this.e2Engine.recordLocalMetric === 'function') {
      const mode = this.e1Engine ? this.e1Engine.getStatus().mode : SYNC_MODES.FULL;
      const fullBytes = new TextEncoder().encode(this.rgaEngine.getText()).length;
      const payloadBytes = ackTargets.length > 0 ? new TextEncoder().encode(JSON.stringify(ackTargets)).length : 0;
      this.e2Engine
        .recordLocalMetric({
          docId: this.docId,
          server: serverId,
          mode,
          payloadBytes,
          fullBytes,
          duplicates,
          held: this.rgaEngine.holdBuffer.size,
          success: true,
          converged: this.rgaEngine.holdBuffer.size === 0,
        })
        .catch(() => {});
    }

    this.emitter.emit(E4_EVENTS.ACK_RECEIVED, {
      docId: this.docId,
      serverId,
      forMsgId,
      accepted,
      duplicates,
      vvAfter,
      pendingCount: e2Ack.pendingCount,
    });

    // If more operations remain pending in E2, continue draining
    if (e2Ack.pendingCount > 0 && this.joinedRoom) {
      await this.drainPendingQueue();
    }
  }

  #onDigest(envelope) {
    const localDigest = computeDocumentDigest(this.rgaEngine.getText());
    const result = {
      docId: this.docId,
      serverDigest: envelope.payload.digest,
      localDigest,
      converged: Boolean(envelope.payload.converged) && envelope.payload.digest === localDigest,
      serverVV: envelope.payload.serverVV || {},
    };
    this.lastConvergenceResult = result;
    this.emitter.emit(E4_EVENTS.CONVERGENCE_VERIFIED, result);
  }

  #onPresence(envelope) {
    const { collaborators = [] } = envelope.payload;
    this.collaborators = collaborators;
    this.emitter.emit(E4_EVENTS.PRESENCE_UPDATED, {
      docId: this.docId,
      collaborators: [...this.collaborators],
    });
  }

  async #onError(envelope) {
    const { code, message, forMsgId } = envelope.payload;

    // If an error occurred for an in-flight DELTA batch, revert those operations to PENDING in E2
    if (forMsgId && this.inFlightBatches.has(forMsgId)) {
      const batch = this.inFlightBatches.get(forMsgId);
      this.inFlightBatches.delete(forMsgId);
      await this.e2Engine.handleSendFailure(this.docId, batch.ops, batch.serverId, {
        error: new Error(`${code}: ${message}`),
        scheduleRetry: false,
      });
    }

    this.emitter.emit(E4_EVENTS.PROTOCOL_ERROR, {
      docId: this.docId,
      code,
      message,
      forMsgId,
    });
  }

  // ---------------------------------------------------------------------------
  // Disconnect, Reconnection & Shutdown
  // ---------------------------------------------------------------------------

  async #failInFlightBatches(reason = 'WebSocket disconnected before acknowledgment.') {
    if (this.inFlightBatches.size === 0) return;
    const batches = Array.from(this.inFlightBatches.values());
    this.inFlightBatches.clear();

    for (const batch of batches) {
      await this.e2Engine.handleSendFailure(this.docId, batch.ops, batch.serverId, {
        error: new Error(reason),
        scheduleRetry: false,
      });
    }
  }

  async #handleSocketDisconnect(closeCode) {
    await this.#failInFlightBatches();

    if (this.#intentionallyClosed) {
      if (this.connectionState !== CONNECTION_STATES.OFFLINE) {
        this.#setConnectionState(CONNECTION_STATES.DISCONNECTED);
      }
      return;
    }

    // Do not auto-reconnect on terminal 4401 authentication rejection
    if (closeCode === 4401) {
      this.#setConnectionState(CONNECTION_STATES.DISCONNECTED);
      return;
    }

    if (this.e1Engine && this.e1Engine.getStatus().mode === SYNC_MODES.QUEUE) {
      this.#setConnectionState(CONNECTION_STATES.OFFLINE);
      return;
    }

    this.#scheduleReconnect();
  }

  #scheduleReconnect() {
    this.#setConnectionState(CONNECTION_STATES.RECONNECTING);
    this.reconnectionManager.schedule(async () => {
      if (this.#intentionallyClosed) return;
      await this.connect();
    });
  }

  #startHeartbeat() {
    this.#stopHeartbeat();
    if (!this.heartbeatIntervalMs || this.heartbeatIntervalMs <= 0) return;
    this.#heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== 1) return;
      try {
        this.ws.send(
          encodeMessage(MESSAGE_TYPES.PING, {
            payload: { t: Date.now() },
          }),
        );
      } catch {
        // Ignore transient send errors; close listener will trigger reconnect
      }
    }, this.heartbeatIntervalMs);
    this.#heartbeatTimer.unref?.();
  }

  #stopHeartbeat() {
    if (this.#heartbeatTimer !== null) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
  }

  #closeCurrentSocket({ intentional = true } = {}) {
    this.#intentionallyClosed = intentional;
    this.#stopHeartbeat();
    if (this.#coalesceTimer !== null) {
      this.clearTimer(this.#coalesceTimer);
      this.#coalesceTimer = null;
    }
    const socket = this.ws;
    this.ws = null;
    this.joinedRoom = false;
    if (socket) {
      try {
        socket.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  /**
   * Gracefully leaves the document room, cancels timers, and closes the WebSocket connection.
   * Closes the socket synchronously before awaiting IndexedDB cleanup so a subsequent
   * connect() call (e.g. under React StrictMode) is never clobbered.
   */
  async disconnect() {
    this.#intentionallyClosed = true;
    this.reconnectionManager.cancel();
    this.leaveDocument();
    this.#closeCurrentSocket({ intentional: true });
    this.#setConnectionState(CONNECTION_STATES.DISCONNECTED);
    await this.#failInFlightBatches('Client disconnected.');
  }

  async shutdown() {
    for (const unsub of this.#unsubE1.splice(0)) {
      try {
        unsub();
      } catch {
        // Ignore unsubscribe errors
      }
    }
    await this.disconnect();
  }
}
