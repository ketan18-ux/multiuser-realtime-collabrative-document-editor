export {
  RgaNode,
  HEAD_SITE,
  HEAD_SEQ,
  HEAD_KEY,
  opKey,
  isHeadRef,
  compareRgaOrder,
} from './rga/rgaNode.js';
export { RgaList } from './rga/rgaList.js';
export { RgaEngine } from './rga/rgaEngine.js';

export {
  OperationValidationError,
  MAX_SITE_ID_LENGTH,
  MAX_OPERATION_BYTES,
  MAX_BATCH_OPERATIONS,
  normalizeKind,
  isValidSiteId,
  isSupportedChar,
  sanitizeDocumentText,
  validateAndNormalizeOperation,
  normalizeOperation,
  toCanonicalPromptOperation,
} from './operations/operationValidator.js';
export { OperationFactory, generateSiteId } from './operations/operationFactory.js';
export { OperationApplier } from './operations/operationApplier.js';

export {
  getUtf8ByteLength,
  createDeltaEnvelope,
  encodeDelta,
  batchAndEncodeDeltas,
  computeDeltaForPeer,
  measureDeltaEfficiency,
} from './delta/deltaEncoder.js';
export { decodeDelta } from './delta/deltaDecoder.js';

export { AppliedOperations } from './conflict/appliedOperations.js';
export { HoldBuffer } from './conflict/holdBuffer.js';
export { ConflictResolver } from './conflict/conflictResolver.js';

export { VersionVector } from './version-vector/versionVector.js';
export {
  computeDocumentDigest,
  verifyReplicaConvergence,
  E3MetricsCollector,
} from './metrics/e3Metrics.js';
export { E3DocumentStore } from './e3DocumentStore.js';
