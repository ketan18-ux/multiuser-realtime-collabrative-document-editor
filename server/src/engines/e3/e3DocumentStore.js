import { RgaEngine } from './rga/rgaEngine.js';
import { encodeDelta, getUtf8ByteLength } from './delta/deltaEncoder.js';
import { decodeDelta } from './delta/deltaDecoder.js';
import { E3MetricsCollector, computeDocumentDigest } from './metrics/e3Metrics.js';
import { sanitizeDocumentText } from './operations/operationValidator.js';

/**
 * Coordinates E3 (RGA + VersionVector + Delta + Metrics) with the SQLite / PostgreSQL
 * database adapter (`ops`, `doc_version_vector`, `sync_metrics`, and `documents.content` snapshot).
 */
export class E3DocumentStore {
  constructor({ db, serverType = 'local' }) {
    if (!db) {
      throw new Error('E3DocumentStore requires a configured database adapter.');
    }
    this.db = db;
    this.serverType = serverType;
    this.metricsCollector = new E3MetricsCollector({ db });
  }

  /**
   * Ensures that a document with pre-existing `documents.content` snapshot text
   * has deterministic seed operations (`seed:1..N`) persisted in `ops` before
   * applying deltas or generating catch-up responses.
   */
  async ensureSeededFromContent(docId, fallbackContent = null) {
    if (!fallbackContent || typeof fallbackContent !== 'string') return;
    const storedOps = await this.db.ops.listForDocument(docId);
    if (storedOps.length === 0) {
      const seedEngine = new RgaEngine({ docId });
      const seedOps = seedEngine.seedFromText(fallbackContent);
      if (seedOps.length > 0) {
        await this.db.ops.appendBatch(docId, seedOps);
      }
    }
  }

  /**
   * Reconstructs a document's RGA state by replaying its stored operation log (`ops`).
   */
  async reconstructDocument(docId, { siteId, preloadedOps = null, preloadedVV = null } = {}) {
    const [storedOps, storedVV] = await Promise.all([
      preloadedOps !== null ? Promise.resolve(preloadedOps) : this.db.ops.listForDocument(docId),
      preloadedVV !== null
        ? Promise.resolve(preloadedVV)
        : this.db.versionVectors.getForDocument(docId),
    ]);

    const engine = new RgaEngine({ docId, ...(siteId ? { siteId } : {}) });
    if (storedOps.length > 0) {
      engine.applyOperations(storedOps, { enforceMaxBatch: false });
    }
    for (const [site, maxSeq] of Object.entries(storedVV)) {
      engine.versionVector.setWatermark(site, maxSeq);
    }

    const text = engine.getText();
    return {
      engine,
      text,
      digest: computeDocumentDigest(text),
      versionVector: engine.getVersionVectorObject(),
      opCount: storedOps.length,
    };
  }

  /**
   * Validates, applies, and persists an incoming delta batch into `ops` and `doc_version_vector`,
   * optionally refreshes the materialized snapshot in `documents.content`, and records a KPI row
   * in `sync_metrics`.
   */
  async applyAndPersistDelta(
    docId,
    deltaPayload,
    {
      userId = null,
      server = this.serverType,
      mode = 'delta',
      updateSnapshot = true,
      expectedDigest = null,
      recoveryOutcome = null,
    } = {},
  ) {
    const decoded = decodeDelta(deltaPayload);
    const dbResult = await this.db.ops.appendBatch(docId, decoded.ops);

    const reconstructed = await this.reconstructDocument(docId, {
      preloadedVV: dbResult.versionVector,
    });
    const sanitizedText = sanitizeDocumentText(reconstructed.text);

    const fullBytes = getUtf8ByteLength(sanitizedText);
    const converged =
      expectedDigest !== null
        ? reconstructed.digest === expectedDigest
        : reconstructed.engine.holdBuffer.size === 0;

    const [, metricRow] = await Promise.all([
      updateSnapshot && userId
        ? this.db.documents.update(docId, { content: sanitizedText }, { userId })
        : Promise.resolve(null),
      this.metricsCollector.persistMetric({
        docId,
        userId,
        server,
        mode,
        payloadBytes: decoded.payloadBytes,
        fullBytes,
        success: true,
        converged,
        recoveryOutcome,
      }),
    ]);

    return {
      docId,
      insertedCount: dbResult.insertedCount,
      duplicateCount: dbResult.duplicateCount,
      versionVector: dbResult.versionVector,
      text: sanitizedText,
      digest: reconstructed.digest,
      heldCount: reconstructed.engine.holdBuffer.size,
      metric: metricRow,
    };
  }

  /**
   * Generates a catch-up delta (`SYNC_RESP`) for a client presenting `clientVersionVector`.
   * Includes `fullText` only when the client's version vector is empty (initial load).
   */
  async generateCatchUpDelta(docId, clientVersionVector = {}) {
    const [allOps, serverVV] = await Promise.all([
      this.db.ops.listForDocument(docId),
      this.db.versionVectors.getForDocument(docId),
    ]);
    const missingOps = allOps.filter(
      (op) => op.id.seq > (clientVersionVector?.[op.id.site] ?? 0),
    );
    const encoded = encodeDelta(missingOps, {
      docId,
      versionVector: serverVV,
    });

    const isClientEmpty = Object.keys(clientVersionVector || {}).length === 0;
    let fullText;
    if (isClientEmpty) {
      const { text } = await this.reconstructDocument(docId, {
        preloadedOps: allOps,
        preloadedVV: serverVV,
      });
      fullText = text;
    }

    return {
      ...encoded,
      serverVersionVector: serverVV,
      ...(isClientEmpty ? { fullText } : {}),
    };
  }
}
