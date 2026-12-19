import { NETWORK_THRESHOLDS } from '../classifier/networkClassifier.js';

export const DEFAULT_BLOB_PROBE_BYTES = 20480; // 20 KB
export const MIN_VALID_THROUGHPUT_BYTES = 256;

/**
 * Measures Round-Trip Time (RTT) and Downlink Throughput (Mbps) against a target
 * server endpoint (`local` or `cloud`).
 *
 * Clearly distinguishes:
 *  - Measured RTT (`rttMs`)
 *  - Measured throughput (`downlinkMbps`, `throughputSource: 'measured'`)
 *  - Browser-estimated network information (`browserEstimate`)
 *  - Missing measurements (`downlinkMbps: null`, `throughputSource: 'unavailable'`)
 */
export class NetworkProber {
  constructor({
    fetchImpl = (...args) => globalThis.fetch(...args),
    perfNow = () => performance.now(),
    now = () => Date.now(),
    timeoutMs = NETWORK_THRESHOLDS.PROBE_TIMEOUT_MS,
    healthPath = '/api/health',
    blobPath = '/api/blob',
    blobSizeBytes = DEFAULT_BLOB_PROBE_BYTES,
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.perfNow = perfNow;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.healthPath = healthPath;
    this.blobPath = blobPath;
    this.blobSizeBytes = blobSizeBytes;
  }

  /**
   * Reads optional browser Network Information API hint without ever treating it
   * as an actual measured throughput value.
   */
  getBrowserNetworkEstimate() {
    const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
    if (!conn) return null;
    return {
      effectiveType: conn.effectiveType ?? null,
      estimatedDownlinkMbps:
        typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) ? conn.downlink : null,
      estimatedRttMs:
        typeof conn.rtt === 'number' && Number.isFinite(conn.rtt) ? conn.rtt : null,
      saveData: Boolean(conn.saveData),
    };
  }

  /**
   * Executes a fetch with a strict timeout (default 5,000 ms).
   */
  async #fetchWithTimeout(url, options = {}, timeoutMs = this.timeoutMs) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const response = await this.fetchImpl(url, {
        ...options,
        cache: 'no-store',
        credentials: 'include',
        headers: {
          'Cache-Control': 'no-store',
          ...(options.headers || {}),
        },
        signal: controller.signal,
      });
      return { response, timedOut: false };
    } catch (error) {
      if (timedOut || error?.name === 'AbortError' || /timeout|aborted/i.test(error?.message || '')) {
        return { response: null, timedOut: true, error };
      }
      return { response: null, timedOut: false, error };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Measures RTT in milliseconds using the lightweight health-check endpoint (`/api/health`).
   */
  async measureRtt(baseUrl = '') {
    const separator = this.healthPath.includes('?') ? '&' : '?';
    const url = `${baseUrl}${this.healthPath}${separator}t=${this.now()}`;
    const start = this.perfNow();

    const { response, timedOut, error } = await this.#fetchWithTimeout(url, { method: 'GET' });
    const elapsedMs = Number((this.perfNow() - start).toFixed(2));

    if (timedOut) {
      return {
        ok: false,
        rttMs: null,
        timedOut: true,
        serverError: false,
        invalidResponse: false,
        error: 'Probe timed out after 5000ms.',
        measuredAt: this.now(),
      };
    }

    if (!response) {
      return {
        ok: false,
        rttMs: null,
        timedOut: false,
        serverError: false,
        invalidResponse: false,
        error: error?.message || 'Network request failed.',
        measuredAt: this.now(),
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        rttMs: null,
        timedOut: false,
        serverError: response.status >= 500,
        status: response.status,
        invalidResponse: false,
        error: `Probe returned HTTP ${response.status}.`,
        measuredAt: this.now(),
      };
    }

    // Validate lightweight JSON health payload
    let body = null;
    try {
      body = await response.json();
    } catch {
      return {
        ok: false,
        rttMs: null,
        timedOut: false,
        serverError: false,
        invalidResponse: true,
        error: 'Probe response was not valid JSON.',
        measuredAt: this.now(),
      };
    }

    if (!body || body.status !== 'ok' || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
      return {
        ok: false,
        rttMs: null,
        timedOut: false,
        serverError: false,
        invalidResponse: true,
        error: 'Probe response payload was invalid.',
        measuredAt: this.now(),
      };
    }

    return {
      ok: true,
      rttMs: elapsedMs,
      timedOut: false,
      serverError: false,
      invalidResponse: false,
      measuredAt: this.now(),
    };
  }

  /**
   * Measures downlink throughput in Mbps by downloading a small probe payload
   * (default 20 KB) and computing `(bytes * 8) / (elapsedSeconds * 1_000_000)`.
   *
   * Never fabricates a throughput value if the measurement fails, times out,
   * or transfers an unreliably tiny payload.
   */
  async measureThroughput(baseUrl = '', { sizeBytes = this.blobSizeBytes } = {}) {
    const url = `${baseUrl}${this.blobPath}?size=${sizeBytes}&t=${this.now()}`;
    const start = this.perfNow();

    const { response, timedOut, error } = await this.#fetchWithTimeout(url, { method: 'GET' });

    if (timedOut) {
      return {
        ok: false,
        downlinkMbps: null,
        throughputSource: 'unavailable',
        timedOut: true,
        bytesTransferred: 0,
        elapsedMs: null,
        error: 'Throughput measurement timed out.',
        measuredAt: this.now(),
      };
    }

    if (!response || !response.ok) {
      return {
        ok: false,
        downlinkMbps: null,
        throughputSource: 'unavailable',
        timedOut: false,
        bytesTransferred: 0,
        elapsedMs: null,
        error: error?.message || `Throughput probe failed with status ${response?.status ?? 'network_error'}.`,
        measuredAt: this.now(),
      };
    }

    let bytesTransferred = 0;
    try {
      if (typeof response.arrayBuffer === 'function') {
        const buffer = await response.arrayBuffer();
        bytesTransferred = buffer.byteLength;
      } else if (typeof response.text === 'function') {
        const text = await response.text();
        bytesTransferred = new TextEncoder().encode(text).length;
      }
    } catch (readErr) {
      return {
        ok: false,
        downlinkMbps: null,
        throughputSource: 'unavailable',
        timedOut: false,
        bytesTransferred: 0,
        elapsedMs: null,
        error: readErr?.message || 'Failed to read throughput payload.',
        measuredAt: this.now(),
      };
    }

    const elapsedMs = this.perfNow() - start;

    // Reject invalid, zero-duration, or too-small payloads as unreliable
    if (
      !Number.isFinite(elapsedMs) ||
      elapsedMs <= 0 ||
      !Number.isFinite(bytesTransferred) ||
      bytesTransferred < MIN_VALID_THROUGHPUT_BYTES
    ) {
      return {
        ok: false,
        downlinkMbps: null,
        throughputSource: 'unavailable',
        timedOut: false,
        bytesTransferred,
        elapsedMs: Number.isFinite(elapsedMs) ? elapsedMs : null,
        error: 'Throughput measurement was too small or had invalid elapsed duration.',
        measuredAt: this.now(),
      };
    }

    const elapsedSeconds = elapsedMs / 1000;
    const downlinkMbps = Number(((bytesTransferred * 8) / elapsedSeconds / 1_000_000).toFixed(4));

    if (!Number.isFinite(downlinkMbps) || downlinkMbps < 0) {
      return {
        ok: false,
        downlinkMbps: null,
        throughputSource: 'unavailable',
        timedOut: false,
        bytesTransferred,
        elapsedMs,
        error: 'Computed downlink throughput was invalid.',
        measuredAt: this.now(),
      };
    }

    return {
      ok: true,
      downlinkMbps,
      throughputSource: 'measured',
      timedOut: false,
      bytesTransferred,
      elapsedMs: Number(elapsedMs.toFixed(2)),
      measuredAt: this.now(),
    };
  }

  /**
   * Executes a combined probe against `baseUrl` (RTT probe + optional throughput probe).
   */
  async probeServer(baseUrl = '', { measureDownlink = true } = {}) {
    const rttResult = await this.measureRtt(baseUrl);
    const browserEstimate = this.getBrowserNetworkEstimate();

    if (!rttResult.ok) {
      return {
        ok: false,
        rttMs: null,
        downlinkMbps: null,
        throughputSource: 'unavailable',
        timedOut: rttResult.timedOut,
        serverError: rttResult.serverError,
        invalidResponse: rttResult.invalidResponse,
        error: rttResult.error,
        browserEstimate,
        measuredAt: rttResult.measuredAt,
      };
    }

    let throughputResult = null;
    if (measureDownlink) {
      throughputResult = await this.measureThroughput(baseUrl);
    }

    return {
      ok: true,
      rttMs: rttResult.rttMs,
      downlinkMbps: throughputResult?.ok ? throughputResult.downlinkMbps : null,
      throughputSource: throughputResult?.ok ? 'measured' : 'unavailable',
      timedOut: false,
      serverError: false,
      invalidResponse: false,
      browserEstimate,
      measuredAt: this.now(),
    };
  }
}
