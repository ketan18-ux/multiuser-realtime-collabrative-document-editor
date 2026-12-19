import { useCallback, useEffect, useRef, useState } from 'react';
import { RgaEngine } from '../../../server/src/engines/e3/rga/rgaEngine.js';
import { E2Engine, E2_EVENTS } from '../engines/e2/index.js';
import {
  E4ClientEngine,
  E4_EVENTS,
  CONNECTION_STATES,
  CONNECTION_STATE_LABELS,
} from '../engines/e4/index.js';
import { cacheDocument } from '../storage/indexedDB.js';

/**
 * React hook binding a document editor session to E4 (`E4ClientEngine`),
 * E3 (`RgaEngine`), E2 (`E2Engine`), and E1 (`E1Engine`).
 *
 * `autoConnect` defaults to `true` so opening a document automatically starts
 * the collaboration session, connects E1 <-> E2 <-> E3 <-> E4, and cleans up on unmount.
 */
export function useCollaborationSession({
  docId,
  userId = 'default',
  e1Engine = null,
  autoConnect = true,
  onRemoteText,
} = {}) {
  const sessionRef = useRef(null);
  const onRemoteTextRef = useRef(onRemoteText);

  useEffect(() => {
    onRemoteTextRef.current = onRemoteText;
  }, [onRemoteText]);

  if (!sessionRef.current || sessionRef.current.docId !== docId) {
    if (sessionRef.current?.e4Engine) {
      sessionRef.current.e4Engine.shutdown().catch(() => {});
      sessionRef.current.e2Engine.shutdown();
    }

    const rgaEngine = new RgaEngine({ docId });
    const e2Engine = new E2Engine({ userId });
    if (e1Engine) {
      e1Engine.connectE2(e2Engine);
    }

    const e4Engine = new E4ClientEngine({
      docId: docId || 'pending-doc',
      rgaEngine,
      e2Engine,
      e1Engine,
      userId,
      cloudWsUrl: import.meta.env?.VITE_CLOUD_WS_URL || null,
    });

    sessionRef.current = {
      docId,
      rgaEngine,
      e2Engine,
      e4Engine,
    };
  }

  const [collabStatus, setCollabStatus] = useState(() =>
    sessionRef.current.e4Engine.getStatus(),
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [offlineStatus, setOfflineStatus] = useState(() =>
    sessionRef.current.e2Engine.getOfflineStatus(),
  );
  const [memoryBufferStatus, setMemoryBufferStatus] = useState(() =>
    sessionRef.current.e2Engine.getMemoryBufferStatus(),
  );
  const [storageWarning, setStorageWarning] = useState('');

  const refreshStatus = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    const status = current.e4Engine.getStatus();
    setCollabStatus(status);
    setOfflineStatus(current.e2Engine.getOfflineStatus());
    setMemoryBufferStatus(current.e2Engine.getMemoryBufferStatus());
    if (current.docId) {
      try {
        const count = await current.e2Engine.getPendingCount(
          current.docId,
          status.activeServerId || 'local',
        );
        setPendingCount(count);
      } catch {
        // Ignore transient IndexedDB read errors during teardown
      }
    }
  }, []);

  /**
   * Merges operations into the local RGA and, if anything new was integrated, pushes the
   * resulting text to the editor in the SAME synchronous tick. Keeping the editor and the
   * RGA in lockstep is what makes concurrent edits from other tabs/users merge correctly:
   * local CodeMirror positions are only valid while both hold identical text.
   */
  const mergeOperationsIntoEditor = useCallback((ops) => {
    const current = sessionRef.current;
    if (!current || !Array.isArray(ops) || ops.length === 0) return [];
    const { appliedOps } = current.rgaEngine.applyOperations(ops, { enforceMaxBatch: false });
    if (appliedOps.length > 0) {
      onRemoteTextRef.current?.(current.rgaEngine.getText(), appliedOps);
    }
    return appliedOps;
  }, []);

  /**
   * Initializes/recovers the document's E2 queue & E3 RGA state when the editor opens a document.
   * Preserves any unsynchronized offline operations from IndexedDB `opLog`.
   */
  const initializeDocumentSession = useCallback(
    async (initialDoc, { fromCache = false } = {}) => {
      const current = sessionRef.current;
      if (!current || !docId) return initialDoc?.content ?? '';

      const { rgaEngine, e2Engine, e4Engine } = current;
      const serverId = e4Engine.activeServerId || 'local';
      if (initialDoc) {
        await e2Engine.saveDocument(initialDoc).catch(() => {});
      }

      const hasServerOps = !fromCache && Array.isArray(initialDoc?.ops);

      if (hasServerOps) {
        // 1. Merge the server's canonical operations (CRDT merge — never a snapshot overwrite)
        if (initialDoc.ops.length > 0) {
          mergeOperationsIntoEditor(initialDoc.ops);
          await e2Engine.persistOperations(docId, initialDoc.ops, { userId });
          await e2Engine.handleAcknowledgement(
            docId,
            serverId,
            initialDoc.ops,
            initialDoc.versionVector || null,
          );
          if (initialDoc.versionVector) {
            rgaEngine.acknowledgeServerVersionVector(serverId, initialDoc.versionVector);
          }
        }

        // 2. Merge unacknowledged pending operations (this tab's or another tab's in the same browser)
        const pendingLocal = await e2Engine.getPendingOperations(docId, serverId, {
          includeSending: true,
          maxBatchSize: 0,
        });
        mergeOperationsIntoEditor(pendingLocal);

        let resolvedText =
          rgaEngine.rgaList.getTotalNodeCount() > 0
            ? rgaEngine.getText()
            : (initialDoc?.content ?? '');

        if (rgaEngine.rgaList.getTotalNodeCount() === 0 && resolvedText.length > 0) {
          const seedOps = rgaEngine.seedFromText(resolvedText);
          if (seedOps.length > 0) {
            await e2Engine.persistOperations(docId, seedOps, { userId });
            await e2Engine.handleAcknowledgement(docId, serverId, seedOps);
          }
          resolvedText = rgaEngine.getText();
        }

        if (e4Engine.joinedRoom) {
          await e4Engine.drainPendingQueue().catch(() => {});
        }

        await refreshStatus();
        return rgaEngine.rgaList.getTotalNodeCount() > 0 ? rgaEngine.getText() : resolvedText;
      }

      // Offline load (fromCache) or test mock without server `ops` array:
      // Recover all operations from IndexedDB `opLog`
      const recovered = await e2Engine.recoverDocument(docId, {
        userId,
        rgaEngine,
      });

      let resolvedText = initialDoc?.content ?? '';

      if (recovered.totalOperations > 0 || rgaEngine.rgaList.getTotalNodeCount() > 0) {
        resolvedText = rgaEngine.getText();
      } else if (resolvedText.length > 0) {
        const seedOps = rgaEngine.seedFromText(resolvedText);
        if (seedOps.length > 0) {
          await e2Engine.persistOperations(docId, seedOps, { userId });
          if (!fromCache) {
            await e2Engine.handleAcknowledgement(docId, serverId, seedOps);
          }
        }
      }

      if (e4Engine.joinedRoom) {
        await e4Engine.drainPendingQueue().catch(() => {});
      }

      await refreshStatus();
      return resolvedText;
    },
    [docId, userId, refreshStatus, mergeOperationsIntoEditor],
  );

  /**
   * Handles a local edit from CodeMirror 6 (`{ changeSets, text }`), routing every
   * change set through E3 (RGA op generation) -> E2 (IndexedDB persistence) -> E1 (mode decision) -> E4 WebSocket.
   *
   * All change sets are applied to the RGA SYNCHRONOUSLY (no `await` in between) so a remote
   * operation can never be integrated half-way through a local edit and shift its positions.
   */
  const recordLocalEdit = useCallback(
    async ({ changeSets = [], text = '', title = '' } = {}) => {
      const current = sessionRef.current;
      if (!current || !docId || changeSets.length === 0) return [];

      const { rgaEngine, e2Engine, e4Engine } = current;
      const seedOps = [];
      const allGeneratedOps = [];

      // --- synchronous section: keep RGA identical to the editor ---
      if (rgaEngine.rgaList.getTotalNodeCount() === 0) {
        // Editing a document whose text was never seeded into the RGA: seed the pre-edit text first.
        // Change sets arrive in descending order, so undo them from the last one to rebuild it.
        let preEditText = text;
        for (let i = changeSets.length - 1; i >= 0; i -= 1) {
          const cs = changeSets[i];
          const insertedLen = cs.insert?.length || 0;
          preEditText =
            preEditText.slice(0, cs.from) +
            ' '.repeat(Math.max(0, cs.to - cs.from)) +
            preEditText.slice(cs.from + insertedLen);
        }
        if (preEditText.length > 0) {
          seedOps.push(...rgaEngine.seedFromText(preEditText));
        }
      }
      for (const changeSet of changeSets) {
        allGeneratedOps.push(...rgaEngine.applyLocalChangeSet(changeSet));
      }
      // --- end synchronous section ---

      if (seedOps.length > 0) {
        await e2Engine.persistOperations(docId, seedOps, { userId });
      }
      if (allGeneratedOps.length > 0) {
        await e4Engine.submitLocalOperations(allGeneratedOps);
      }

      const materializedText = rgaEngine.getText();

      // Update local document cache & snapshot in IndexedDB immediately so offline reloads preserve the latest state
      await cacheDocument({
        id: docId,
        ...(title ? { title } : {}),
        content: materializedText,
        preview: materializedText.slice(0, 240),
        contentLength: materializedText.length,
        updatedAt: new Date().toISOString(),
      }).catch(() => {});

      await e2Engine
        .saveSnapshot({
          docId,
          userId,
          content: materializedText,
          versionVector: rgaEngine.getVersionVectorObject(),
        })
        .catch(() => {});

      await refreshStatus();
      return allGeneratedOps;
    },
    [docId, userId, refreshStatus],
  );

  /**
   * Records that the active server has persisted operations after a successful HTTP save.
   * When the server's version vector is supplied, only operations it actually covers are
   * acknowledged — edits typed while the request was in flight stay pending and are sent later.
   */
  const acknowledgeServerSync = useCallback(
    async ({ serverVV = null } = {}) => {
      const current = sessionRef.current;
      if (!current || !docId) return;
      const { rgaEngine, e2Engine, e4Engine } = current;
      const serverId = e4Engine.activeServerId || 'local';

      // If WebSocket is open and in room, drain any pending ops over WS so the server
      // persists them in `ops`, broadcasts DELTA to other tabs, and replies with ACK.
      if (e4Engine.joinedRoom) {
        await e4Engine.drainPendingQueue().catch(() => {});
      }

      if (serverVV && typeof serverVV === 'object') {
        const ack = await e2Engine
          .handleAcknowledgement(docId, serverId, [], serverVV)
          .catch(() => null);
        rgaEngine.acknowledgeServerVersionVector(serverId, serverVV);
        if (ack) e4Engine.pendingCount = ack.pendingCount;
        e4Engine.lastSyncedAt = new Date().toISOString();
      } else if (e4Engine.inFlightBatches.size === 0) {
        // Legacy servers that do not report a version vector: acknowledge the full local history
        const allOps = rgaEngine.getOperations();
        const currentVV = rgaEngine.getVersionVectorObject();
        if (allOps.length > 0 || Object.keys(currentVV).length > 0) {
          await e2Engine
            .handleAcknowledgement(docId, serverId, allOps, currentVV)
            .catch(() => {});
          rgaEngine.acknowledgeServerVersionVector(serverId, currentVV);
          e4Engine.pendingCount = 0;
          e4Engine.lastSyncedAt = new Date().toISOString();
        }
      }
      await refreshStatus();
    },
    [docId, refreshStatus],
  );

  useEffect(() => {
    const current = sessionRef.current;
    if (!current) return undefined;
    const { e4Engine, e2Engine } = current;

    if (e1Engine) {
      e1Engine.connectE2(e2Engine);
    }

    const unsubConn = e4Engine.on(E4_EVENTS.CONNECTION_STATE_CHANGED, refreshStatus);
    const unsubPresence = e4Engine.on(E4_EVENTS.PRESENCE_UPDATED, refreshStatus);
    const unsubSync = e4Engine.on(E4_EVENTS.SYNC_COMPLETED, refreshStatus);
    const unsubAck = e4Engine.on(E4_EVENTS.ACK_RECEIVED, refreshStatus);
    const unsubRemote = e4Engine.on(E4_EVENTS.REMOTE_OPERATIONS_APPLIED, (evt) => {
      refreshStatus();
      onRemoteTextRef.current?.(evt.text, evt.appliedOps);
    });

    const unsubQueue = e2Engine.on(E2_EVENTS.PENDING_QUEUE_UPDATED, refreshStatus);
    const unsubPersisted = e2Engine.on(E2_EVENTS.OPERATION_PERSISTED, refreshStatus);
    const unsubOffline = e2Engine.on(E2_EVENTS.OFFLINE_STATE_CHANGED, refreshStatus);
    const unsubFlag = e2Engine.on(E2_EVENTS.OFFLINE_FLAG_CHANGED, refreshStatus);
    const unsubMemFull = e2Engine.on(E2_EVENTS.MEMORY_LIMIT_REACHED, (evt) => {
      setMemoryBufferStatus({ size: evt.size, max: evt.max, full: true });
      setStorageWarning(
        `Offline memory fallback buffer reached its ${evt.max}-operation limit. Editing is paused until IndexedDB storage recovers.`,
      );
    });
    const unsubMemCleared = e2Engine.on(E2_EVENTS.MEMORY_LIMIT_CLEARED, (evt) => {
      setMemoryBufferStatus({ size: evt.size, max: evt.max, full: false });
      setStorageWarning('');
    });
    const unsubStorageErr = e2Engine.on(E2_EVENTS.STORAGE_ERROR, (evt) => {
      if (evt?.message) {
        setStorageWarning(evt.message);
      }
      refreshStatus();
    });

    e2Engine.initialize({ userId, attachListeners: true }).catch(() => {});

    if (autoConnect && docId && typeof WebSocket !== 'undefined') {
      e4Engine.connect().catch(() => {});
    }

    return () => {
      unsubConn();
      unsubPresence();
      unsubSync();
      unsubAck();
      unsubRemote();
      unsubQueue();
      unsubPersisted();
      unsubOffline();
      unsubFlag();
      unsubMemFull();
      unsubMemCleared();
      unsubStorageErr();
      e4Engine.shutdown().catch(() => {});
      e2Engine.shutdown();
    };
  }, [docId, userId, e1Engine, autoConnect, refreshStatus]);

  const retryStorageFlush = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return { flushedCount: 0, remainingCount: 0 };
    const result = await current.e2Engine.flushMemoryFallback();
    if (result.remainingCount === 0) {
      setStorageWarning('');
    }
    await refreshStatus();
    return result;
  }, [refreshStatus]);

  const getLocalOperations = useCallback(() => {
    const current = sessionRef.current;
    if (!current) return [];
    try {
      const serverId = current.e4Engine.activeServerId || 'local';
      const delta = current.rgaEngine.generateDeltaForServer(serverId);
      if (Array.isArray(delta?.ops)) {
        return delta.ops;
      }
    } catch {
      // Fallback to full local operation list
    }
    return current.rgaEngine?.getOperations() || [];
  }, []);

  return {
    collabStatus,
    connectionState: collabStatus.connectionState || CONNECTION_STATES.DISCONNECTED,
    connectionStateLabel:
      collabStatus.connectionStateLabel ||
      CONNECTION_STATE_LABELS[CONNECTION_STATES.DISCONNECTED],
    collaborators: collabStatus.collaborators || [],
    pendingCount,
    lastSyncedAt: collabStatus.lastSyncedAt || null,
    offlineStatus,
    memoryBufferStatus,
    memoryBufferFull: Boolean(memoryBufferStatus?.full),
    storageWarning,
    retryStorageFlush,
    initializeDocumentSession,
    recordLocalEdit,
    acknowledgeServerSync,
    getLocalOperations,
    e4Engine: sessionRef.current.e4Engine,
    e2Engine: sessionRef.current.e2Engine,
    rgaEngine: sessionRef.current.rgaEngine,
  };
}
