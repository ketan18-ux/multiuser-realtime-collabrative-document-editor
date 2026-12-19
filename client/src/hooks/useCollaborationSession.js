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

export function useCollaborationSession({
  docId,
  userId = 'default',
  e1Engine = null,
  autoConnect = true,
  onRemoteText,
} = {}) {
  const sessionRef = useRef(null);
  const onRemoteTextRef = useRef(onRemoteText);
  const cursorTimerRef = useRef(null);
  const lastCursorRef = useRef(null);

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

  const [collabStatus, setCollabStatus] = useState(() => sessionRef.current.e4Engine.getStatus());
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
      } catch {}
    }
  }, []);

  const mergeOperationsIntoEditor = useCallback((ops) => {
    const current = sessionRef.current;
    if (!current || !Array.isArray(ops) || ops.length === 0) return [];
    const { appliedOps } = current.rgaEngine.applyOperations(ops, { enforceMaxBatch: false });
    if (appliedOps.length > 0) {
      onRemoteTextRef.current?.(current.rgaEngine.getText(), appliedOps);
    }
    return appliedOps;
  }, []);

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

  const recordLocalEdit = useCallback(
    async ({ changeSets = [], text = '', title = '' } = {}) => {
      const current = sessionRef.current;
      if (!current || !docId || changeSets.length === 0) return [];

      const { rgaEngine, e2Engine, e4Engine } = current;
      const seedOps = [];
      const allGeneratedOps = [];

      if (rgaEngine.rgaList.getTotalNodeCount() === 0) {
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

      if (seedOps.length > 0) {
        await e2Engine.persistOperations(docId, seedOps, { userId });
      }
      if (allGeneratedOps.length > 0) {
        await e4Engine.submitLocalOperations(allGeneratedOps);
      }

      const materializedText = rgaEngine.getText();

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

  const acknowledgeServerSync = useCallback(
    async ({ serverVV = null } = {}) => {
      const current = sessionRef.current;
      if (!current || !docId) return;
      const { rgaEngine, e2Engine, e4Engine } = current;
      const serverId = e4Engine.activeServerId || 'local';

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
        const allOps = rgaEngine.getOperations();
        const currentVV = rgaEngine.getVersionVectorObject();
        if (allOps.length > 0 || Object.keys(currentVV).length > 0) {
          await e2Engine.handleAcknowledgement(docId, serverId, allOps, currentVV).catch(() => {});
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
    } catch {}
    return current.rgaEngine?.getOperations() || [];
  }, []);

  const sendCursorUpdate = useCallback((cursor) => {
    const current = sessionRef.current;
    if (!current || !cursor) return;
    const anchor = Number(cursor.anchor);
    const head = Number(cursor.head);
    if (!Number.isInteger(anchor) || !Number.isInteger(head) || anchor < 0 || head < 0) return;

    const prev = lastCursorRef.current;
    if (prev && prev.anchor === anchor && prev.head === head) return;
    lastCursorRef.current = { anchor, head };

    if (cursorTimerRef.current) {
      clearTimeout(cursorTimerRef.current);
    }
    cursorTimerRef.current = setTimeout(() => {
      cursorTimerRef.current = null;
      current.e4Engine.sendPresence({ status: 'online', cursor: { anchor, head } });
    }, 80);
  }, []);

  useEffect(() => {
    return () => {
      if (cursorTimerRef.current) {
        clearTimeout(cursorTimerRef.current);
      }
    };
  }, []);

  const collaboratorsList = collabStatus.collaborators || [];
  const remoteCursors = collaboratorsList
    .filter((c) => c.userId && c.userId !== userId && c.cursor)
    .map((c) => ({
      userId: c.userId,
      name: c.displayName || c.name || 'Collaborator',
      anchor: c.cursor.anchor,
      head: c.cursor.head,
    }));

  return {
    collabStatus,
    connectionState: collabStatus.connectionState || CONNECTION_STATES.DISCONNECTED,
    connectionStateLabel:
      collabStatus.connectionStateLabel || CONNECTION_STATE_LABELS[CONNECTION_STATES.DISCONNECTED],
    collaborators: collaboratorsList,
    remoteCursors,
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
    sendCursorUpdate,
    e4Engine: sessionRef.current.e4Engine,
    e2Engine: sessionRef.current.e2Engine,
    rgaEngine: sessionRef.current.rgaEngine,
  };
}
