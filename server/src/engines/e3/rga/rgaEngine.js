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

export class RgaEngine {
  constructor({ docId = null, siteId = generateSiteId(), initialSeq = 0, initialClock = 0 } = {}) {
    this.docId = docId;
    this.siteId = siteId;

    this.rgaList = new RgaList();
    this.appliedOperations = new AppliedOperations();
    this.holdBuffer = new HoldBuffer();
    this.versionVector = new VersionVector();

    this.serverVersionVectors = {
      local: new VersionVector(),
      cloud: new VersionVector(),
    };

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

  localDelete(index, count = 1) {
    if (!Number.isInteger(count) || count < 1) {
      throw new OperationValidationError('localDelete count must be a positive integer.');
    }
    const targetNodes = this.rgaList.getVisibleNodesInRange(index, index + count);

    const generatedOps = [];
    for (let i = targetNodes.length - 1; i >= 0; i -= 1) {
      const targetNode = targetNodes[i];
      const op = this.factory.createDelete(targetNode.id);
      this.applyOperation(op);
      generatedOps.push(op);
    }
    return generatedOps;
  }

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

  applyDelta(deltaPayload, options = {}) {
    const decoded = decodeDelta(deltaPayload, options);
    const result = this.applyOperations(decoded.ops, options);
    return {
      ...result,
      payloadBytes: decoded.payloadBytes,
      fullBytes: getUtf8ByteLength(this.getText()),
    };
  }

  generateDeltaForVersionVector(targetVersionVector = {}) {
    return computeDeltaForPeer(this.getOperations(), targetVersionVector, {
      docId: this.docId,
      siteId: this.siteId,
      localVersionVector: this.versionVector,
    });
  }

  generateDeltaForServer(serverName = 'local') {
    const serverVV = this.serverVersionVectors[serverName];
    if (!serverVV) {
      throw new Error(`Unknown server target "${serverName}". Expected "local" or "cloud".`);
    }
    return this.generateDeltaForVersionVector(serverVV);
  }

  acknowledgeServerVersionVector(serverName, remoteVV) {
    const serverVV = this.serverVersionVectors[serverName];
    if (!serverVV) {
      throw new Error(`Unknown server target "${serverName}". Expected "local" or "cloud".`);
    }
    serverVV.merge(remoteVV);
    return serverVV.toObject();
  }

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

  getText() {
    return this.rgaList.getText();
  }

  getOperations() {
    return Array.from(this.operationLog.values());
  }

  getVersionVectorObject() {
    return this.versionVector.toObject();
  }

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
