import { useEffect, useRef, useState } from 'react';
import { E1Engine, E1_EVENTS } from '../engines/e1/index.js';

/**
 * React hook providing live E1 network classification, adaptive sync mode,
 * selected endpoint, and RTT / throughput measurements to the UI.
 *
 * `autoProbe` defaults to `true` so opening the editor starts real network
 * monitoring automatically and cleans up when the editor unmounts.
 */
export function useNetworkStatus({
  e1Instance = null,
  autoProbe = true,
  pingIntervalMs = 2000,
} = {}) {
  const engineRef = useRef(e1Instance);
  if (!engineRef.current) {
    engineRef.current = new E1Engine({
      pingIntervalMs,
      cloudServerUrl: import.meta.env?.VITE_CLOUD_API_URL || null,
    });
  }

  const [networkState, setNetworkState] = useState(() => engineRef.current.getStatus());

  useEffect(() => {
    const engine = engineRef.current;
    const syncState = () => setNetworkState(engine.getStatus());

    const unsubProbe = engine.on(E1_EVENTS.PROBE_COMPLETED, syncState);
    const unsubMode = engine.on(E1_EVENTS.SYNC_MODE_CHANGED, syncState);
    const unsubClass = engine.on(E1_EVENTS.CLASSIFICATION_CHANGED, syncState);
    const unsubEndpoint = engine.on(E1_EVENTS.ENDPOINT_CHANGED, syncState);
    const unsubRecovered = engine.on(E1_EVENTS.NETWORK_RECOVERED, syncState);
    const unsubDegraded = engine.on(E1_EVENTS.NETWORK_DEGRADED, syncState);

    if (autoProbe) {
      engine.startMonitoring({ intervalMs: pingIntervalMs, immediate: true });
    }

    return () => {
      unsubProbe();
      unsubMode();
      unsubClass();
      unsubEndpoint();
      unsubRecovered();
      unsubDegraded();
      if (autoProbe) {
        engine.stopMonitoring();
      }
    };
  }, [autoProbe, pingIntervalMs]);

  return {
    networkState,
    e1Engine: engineRef.current,
  };
}
