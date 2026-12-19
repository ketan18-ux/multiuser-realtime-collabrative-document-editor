import { RgaList } from './rgaList.js';
import { opKey } from './rgaNode.js';
import { AppliedOperations } from '../conflict/appliedOperations.js';
import { HoldBuffer } from '../conflict/holdBuffer.js';
import { ConflictResolver } from '../conflict/conflictResolver.js';
import { VersionVector } from '../version-vector/versionVector.js';
import { OperationFactory, generateSiteId } from '../operations/operationFactory.js';
import { OperationApplier } from '../operations/operationApplier.js';
import {
  OperationValidationError,
  sanitizeDocumentText,
} from '../operations/operationValidator.js';
import {
  encodeDelta,
  computeDeltaForPeer,
  measureDeltaEfficiency,
  getUtf8ByteLength,
} from '../delta/deltaEncoder.js';
import { decodeDelta } from '../delta/deltaDecoder.js';
import { computeDocumentDigest } from '../metrics/e3Metrics.js';

/**
 * Main E3 Replica / Document Engine combining:
 *  - RgaList (doubly linked list + O(1) node HashMap + tombstones)
 *  - OperationFactory (siteId, monotonic seq, Lamport clock)
 *  - ConflictResolver (AppliedOperations set + HoldBuffer + deterministic RGA ordering)
 *  - VersionVector (contiguous watermark + out-of-order tracking + local/cloud peer tracking)
 *  - Delta generation, serialization, and application
 */
export class RgaEngine {
  constructor({ docId = null, siteId = generateSiteId(), initialSeq = 0, initialClock = 0 } = {}) {
    this.docId = docId;
    this.siteId = siteId;

    this.rgaList = new RgaList();
    this.appliedOperations = new AppliedOperations();
    this.holdBuffer = new HoldBuffer();
    this.versionVector = new VersionVector();

    /**
     * Tracks known version vectors for local and cloud servers independently so
     * E2/E4 can synchronize with either server without assuming identical histories.
     */
    this.serverVersionVectors = {
      local: new VersionVector(),
      cloud: new VersionVector(),
    };

    /** Ordered log of all operations applied to this replica (`opKey -> op`). */
    this.operationLog = new Map();

    this.factory = new OperationFactory({
      siteId,
      initialSeq,
      initialClock,
    });

    this.conflictResolver = new ConflictResolver({
      rgaList: this.rgaList,
      appliedOperations: this.appliedOperations,
      holdBuffer: this.holdBuffer,
      versionVector: this.versionVector,
      onClockUpdate: (ts) => this.factory.observeTimestamp(ts),
    });

    this.applier = new OperationApplier({
      conflictResolver: this.conflictResolver,
    });
  }

  /**
   * Deterministic seeding for documents that were created with initial snapshot text
   * before any RGA operations were recorded. Because the seed siteId ('seed') and
   * sequence numbers (1..N) are deterministic, any two replicas opening the same
   * Phase 1 document produce identical anchor node IDs.
   */
  seedFromText(text = '', { seedSiteId = 'seed' } = {}) {
    if (this.rgaList.getTotalNodeCount() > 0 || !text || typeof text !== 'string') {
      return [];
    }
    const cleanText = sanitizeDocumentText(text);
    const codePoints = Array.from(cleanText);
    if (codePoints.length === 0) return [];

    const seedOps = [];
    let prevRef = null;
    for (let i = 0; i < codePoints.length; i += 1) {
      const seq = i + 1;
      const op = {
        id: { site: seedSiteId, seq },
        ts: seq,
        kind: 'ins',
        ref: prevRef,
        ch: codePoints[i],
      };
      this.applyOperation(op);
      seedOps.push(op);
      prevRef = { site: seedSiteId, seq };
    }
    return seedOps;
  }

  /**
   * Inserts a single character or multi-character string at 0-based visible `index`.
   * Returns the array of generated RGA insert operations (which can be transmitted as a delta).
   */
  localInsert(index, text) {
    if (typeof text !== 'string' || text.length === 0) {
      throw new OperationValidationError('localInsert requires a non-empty string.');
    }
    const cleanText = sanitizeDocumentText(text);
    const codePoints = Array.from(cleanText);
    if (codePoints.length === 0) {
      throw new OperationValidationError('localInsert text contained no valid characters.');
    }

    const anchorNode = this.rgaList.getVisibleNodeAt(index - 1);
    let currentRef = anchorNode.isHead ? null : { ...anchorNode.id };
    const generatedOps = [];

    for (const ch of codePoints) {
      const op = this.factory.createInsert(ch, currentRef);
      this.applyOperation(op);
      generatedOps.push(op);
      currentRef = { ...op.id };
    }

    return generatedOps;
  }

  /**
   * Deletes `count` visible characters starting at 0-based visible `index`.
   * Returns the array of generated RGA delete operations.
   */
  localDelete(index, count = 1) {
    if (!Number.isInteger(count) || count < 1) {
      throw new OperationValidationError('localDelete count must be a positive integer.');
    }
    const targetNodes = this.rgaList.getVisibleNodesInRange(index, index + count);
    // Emit delete operations from highest visible index to lowest
    const generatedOps = [];
    for (let i = targetNodes.length - 1; i >= 0; i -= 1) {
      const targetNode = targetNodes[i];
      const op = this.factory.createDelete(targetNode.id);
      this.applyOperation(op);
      generatedOps.push(op);
    }
    return generatedOps;
  }

  /**
   * Translates a range replacement edit `{ from, to, insert }` (such as a CodeMirror 6
   * transaction change) into minimal RGA delete + insert operations.
   */
  applyLocalChangeSet({ from, to = from, insert = '' }) {
    if (!Number.isInteger(from) || from < 0 || !Number.isInteger(to) || to < from) {
      throw new OperationValidationError(`Invalid change range [${from}, ${to}).`);
    }
    const ops = [];
    if (to > from) {
      ops.push(...this.localDelete(from, to - from));
    }
    if (insert && insert.length > 0) {
      ops.push(...this.localInsert(from, insert));
    }
    return ops;
  }

  /**
   * Validates and integrates a single local or remote operation.
   */
  applyOperation(rawOp) {
    const start = performance.now();
    const outcome = this.applier.applyOperation(rawOp);
    for (const op of outcome.appliedOps) {
      this.operationLog.set(opKey(op.id), op);
    }
    return {
      ...outcome,
      mergeTimeMs: Number((performance.now() - start).toFixed(4)),
    };
  }

  /**
   * Validates and integrates a batch of operations.
   */
  applyOperations(rawOps, options = {}) {
    const start = performance.now();
    const outcome = this.applier.applyBatch(rawOps, options);
    for (const op of outcome.appliedOps) {
      this.operationLog.set(opKey(op.id), op);
    }
    return {
      ...outcome,
      mergeTimeMs: Number((performance.now() - start).toFixed(4)),
    };
  }

  /**
   * Decodes a serialized or object delta payload and applies its operations.
   */
  applyDelta(deltaPayload, options = {}) {
    const decoded = decodeDelta(deltaPayload, options);
    const result = this.applyOperations(decoded.ops, options);
    return {
      ...result,
      payloadBytes: decoded.payloadBytes,
      fullBytes: getUtf8ByteLength(this.getText()),
    };
  }

  /**
   * Generates a delta containing only operations not yet known by `targetVersionVector`.
   */
  generateDeltaForVersionVector(targetVersionVector = {}) {
    return computeDeltaForPeer(this.getOperations(), targetVersionVector, {
      docId: this.docId,
      siteId: this.siteId,
      localVersionVector: this.versionVector,
    });
  }

  /**
   * Generates a delta specifically for a named server target (`'local'` or `'cloud'`).
   */
  generateDeltaForServer(serverName = 'local') {
    const serverVV = this.serverVersionVectors[serverName];
    if (!serverVV) {
      throw new Error(`Unknown server target "${serverName}". Expected "local" or "cloud".`);
    }
    return this.generateDeltaForVersionVector(serverVV);
  }

  /**
   * Updates the remembered version vector for `'local'` or `'cloud'` server after ACK/SYNC_RESP.
   */
  acknowledgeServerVersionVector(serverName, remoteVV) {
    const serverVV = this.serverVersionVectors[serverName];
    if (!serverVV) {
      throw new Error(`Unknown server target "${serverName}". Expected "local" or "cloud".`);
    }
    serverVV.merge(remoteVV);
    return serverVV.toObject();
  }

  /**
   * Encodes an arbitrary list of operations (such as newly generated local edits) as a delta.
   */
  encodeOperationsDelta(ops) {
    const encoded = encodeDelta(ops, {
      docId: this.docId,
      siteId: this.siteId,
      versionVector: this.versionVector,
    });
    const efficiency = measureDeltaEfficiency(encoded.serialized, this.getText());
    return {
      ...encoded,
      ...efficiency,
    };
  }

  /**
   * Returns the rendered visible document string (excluding all tombstones).
   */
  getText() {
    return this.rgaList.getText();
  }

  /**
   * Returns all applied operations in integration order.
   */
  getOperations() {
    return Array.from(this.operationLog.values());
  }

  /**
   * Returns the current VersionVector snapshot as a plain object.
   */
  getVersionVectorObject() {
    return this.versionVector.toObject();
  }

  /**
   * Returns diagnostic and metric state for this replica.
   */
  getStats() {
    const text = this.getText();
    return {
      docId: this.docId,
      siteId: this.siteId,
      clock: this.factory.clock,
      seq: this.factory.seq,
      visibleChars: this.rgaList.visibleCount,
      totalNodes: this.rgaList.getTotalNodeCount(),
      tombstones: this.rgaList.getTotalNodeCount() - this.rgaList.visibleCount,
      appliedOpsCount: this.appliedOperations.size,
      duplicatesCount: this.appliedOperations.duplicateCount,
      heldOpsCount: this.holdBuffer.size,
      totalHeldEver: this.holdBuffer.totalHeldCount,
      fullBytes: getUtf8ByteLength(text),
      digest: computeDocumentDigest(text),
      versionVector: this.versionVector.toObject(),
    };
  }
}
