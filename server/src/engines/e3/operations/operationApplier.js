import {
  validateAndNormalizeOperation,
  MAX_BATCH_OPERATIONS,
  OperationValidationError,
} from './operationValidator.js';

/**
 * Validates and applies single operations or operation batches against a ConflictResolver.
 */
export class OperationApplier {
  constructor({ conflictResolver, maxBatchSize = MAX_BATCH_OPERATIONS }) {
    this.conflictResolver = conflictResolver;
    this.maxBatchSize = maxBatchSize;
  }

  /**
   * Validates and processes a single operation.
   */
  applyOperation(rawOp) {
    const validated = validateAndNormalizeOperation(rawOp);
    return this.conflictResolver.processOperation(validated);
  }

  /**
   * Validates an entire batch up-front (atomic validation: rejects the batch if any
   * operation is invalid) and then applies each operation in sequence.
   */
  applyBatch(rawOps, { enforceMaxBatch = true } = {}) {
    if (!Array.isArray(rawOps)) {
      throw new OperationValidationError('Operation batch must be an array.');
    }
    if (enforceMaxBatch && rawOps.length > this.maxBatchSize) {
      throw new OperationValidationError(
        `Operation batch size (${rawOps.length}) exceeds limit of ${this.maxBatchSize}.`,
      );
    }

    // Validate all operations before mutating state
    const validatedOps = rawOps.map((op) => validateAndNormalizeOperation(op));

    const appliedOps = [];
    let duplicates = 0;
    let newlyHeld = 0;

    for (const op of validatedOps) {
      const res = this.conflictResolver.processOperation(op);
      if (res.appliedOps.length > 0) {
        appliedOps.push(...res.appliedOps);
      }
      duplicates += res.duplicates;
      newlyHeld += res.held;
    }

    return {
      receivedCount: validatedOps.length,
      appliedCount: appliedOps.length,
      appliedOps,
      duplicates,
      heldCount: this.conflictResolver.holdBuffer.size,
      newlyHeld,
    };
  }
}
