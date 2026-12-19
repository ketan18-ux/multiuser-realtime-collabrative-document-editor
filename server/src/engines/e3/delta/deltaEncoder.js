import {
  validateAndNormalizeOperation,
  MAX_BATCH_OPERATIONS,
} from '../operations/operationValidator.js';
import { VersionVector } from '../version-vector/versionVector.js';

const utf8Encoder = new TextEncoder();

/**
 * Returns the exact UTF-8 byte length of a string or JSON-serializable value.
 */
export function getUtf8ByteLength(value) {
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  return utf8Encoder.encode(str).length;
}

/**
 * Builds a delta envelope containing only the operations required to update a peer.
 */
export function createDeltaEnvelope({ docId = null, siteId = null, ops = [], versionVector = null } = {}) {
  const validatedOps = ops.map((op) => validateAndNormalizeOperation(op));
  const envelope = {
    type: 'DELTA',
    ops: validatedOps,
  };
  if (docId) envelope.docId = docId;
  if (siteId) envelope.siteId = siteId;
  if (versionVector) {
    envelope.versionVector =
      versionVector instanceof VersionVector ? versionVector.toObject() : versionVector;
  }
  return envelope;
}

/**
 * Serializes a delta envelope or array of operations to JSON and measures its UTF-8 byte size.
 */
export function encodeDelta(input, metadata = {}) {
  const envelope = Array.isArray(input)
    ? createDeltaEnvelope({ ...metadata, ops: input })
    : createDeltaEnvelope({ ...input, ...metadata });
  const serialized = JSON.stringify(envelope);
  const payloadBytes = getUtf8ByteLength(serialized);
  return {
    envelope,
    serialized,
    payloadBytes,
    opCount: envelope.ops.length,
  };
}

/**
 * Splits a list of operations into batches of at most `maxBatchSize` (default 200)
 * and encodes each batch as a delta frame.
 */
export function batchAndEncodeDeltas(
  ops,
  { docId = null, siteId = null, versionVector = null, maxBatchSize = MAX_BATCH_OPERATIONS } = {},
) {
  const validated = ops.map((op) => validateAndNormalizeOperation(op));
  if (validated.length === 0) {
    return [];
  }
  const batches = [];
  for (let i = 0; i < validated.length; i += maxBatchSize) {
    const slice = validated.slice(i, i + maxBatchSize);
    batches.push(encodeDelta(slice, { docId, siteId, versionVector }));
  }
  return batches;
}

/**
 * Computes the minimal delta operations needed by a peer with `targetVersionVector`
 * from `knownOperations`, without sending the full document.
 */
export function computeDeltaForPeer(
  knownOperations,
  targetVersionVector,
  { docId = null, siteId = null, localVersionVector = null } = {},
) {
  const missingOps = VersionVector.filterOpsForPeer(knownOperations, targetVersionVector);
  return encodeDelta(missingOps, {
    docId,
    siteId,
    versionVector: localVersionVector,
  });
}

/**
 * Measures actual serialized delta bytes vs full-document UTF-8 bytes (for NFR-4.1).
 */
export function measureDeltaEfficiency(serializedOrEnvelope, fullDocumentText) {
  const serialized =
    typeof serializedOrEnvelope === 'string'
      ? serializedOrEnvelope
      : JSON.stringify(serializedOrEnvelope);
  const payloadBytes = getUtf8ByteLength(serialized);
  const fullBytes = getUtf8ByteLength(fullDocumentText);
  const ratio = fullBytes > 0 ? payloadBytes / fullBytes : 0;

  return {
    payloadBytes,
    fullBytes,
    savedBytes: Math.max(0, fullBytes - payloadBytes),
    ratio,
    percentageOfFull: ratio * 100,
    meetsTenPercentTarget: fullBytes > 0 ? ratio <= 0.1 : true,
  };
}
