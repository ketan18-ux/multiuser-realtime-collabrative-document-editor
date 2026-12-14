import {
  validateAndNormalizeOperation,
  OperationValidationError,
  MAX_BATCH_OPERATIONS,
} from '../operations/operationValidator.js';
import { getUtf8ByteLength } from './deltaEncoder.js';

/**
 * Decodes and validates a delta payload (either a JSON string, a DELTA envelope object,
 * or a raw array of operations).
 */
export function decodeDelta(
  rawPayload,
  { maxBatchSize = MAX_BATCH_OPERATIONS, enforceMaxBatch = true } = {},
) {
  let payloadBytes = 0;
  let parsed = rawPayload;

  if (typeof rawPayload === 'string') {
    payloadBytes = getUtf8ByteLength(rawPayload);
    try {
      parsed = JSON.parse(rawPayload);
    } catch (err) {
      throw new OperationValidationError('Invalid JSON in delta payload.', { cause: err });
    }
  } else if (rawPayload && typeof rawPayload === 'object') {
    payloadBytes = getUtf8ByteLength(JSON.stringify(rawPayload));
  } else {
    throw new OperationValidationError('Delta payload must be a JSON string or object.');
  }

  const rawOps = Array.isArray(parsed) ? parsed : parsed?.ops;
  if (!Array.isArray(rawOps)) {
    throw new OperationValidationError('Delta payload must contain an "ops" array.');
  }

  if (enforceMaxBatch && rawOps.length > maxBatchSize) {
    throw new OperationValidationError(
      `Delta batch size (${rawOps.length}) exceeds maximum allowed (${maxBatchSize}).`,
    );
  }

  const ops = rawOps.map((op) => validateAndNormalizeOperation(op));

  return {
    type: parsed?.type || 'DELTA',
    docId: parsed?.docId ?? null,
    siteId: parsed?.siteId ?? null,
    versionVector: parsed?.versionVector ?? null,
    ops,
    payloadBytes,
  };
}
