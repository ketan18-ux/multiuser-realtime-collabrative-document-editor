import { isHeadRef } from '../rga/rgaNode.js';
import { normalizeOperation } from '../operations/operationValidator.js';

/**
 * Coordinates deterministic CRDT conflict resolution across incoming operations:
 *  1. Deduplicates against `AppliedOperations` and `HoldBuffer`.
 *  2. Checks whether causal dependencies (`op.ref`) exist in `RgaList`.
 *  3. Holds operations with missing dependencies in `HoldBuffer`.
 *  4. Integrates ready operations into `RgaList` and drains `HoldBuffer` to a fixpoint.
 */
export class ConflictResolver {
  constructor({ rgaList, appliedOperations, holdBuffer, versionVector, onClockUpdate }) {
    this.rgaList = rgaList;
    this.appliedOperations = appliedOperations;
    this.holdBuffer = holdBuffer;
    this.versionVector = versionVector;
    this.onClockUpdate = onClockUpdate;
  }

  /**
   * Returns true if the causal dependency of `op` is already present in the RGA list.
   */
  isDependencySatisfied(op) {
    if (op.kind === 'ins') {
      return isHeadRef(op.ref) || this.rgaList.hasNode(op.ref);
    }
    // For delete operations, the target character node must exist in the RGA list.
    return !isHeadRef(op.ref) && this.rgaList.hasNode(op.ref);
  }

  /**
   * Processes a single validated/normalized operation and drains any held operations
   * unblocked by it.
   *
   * Returns `{ status: 'applied' | 'duplicate' | 'held', appliedOps: object[], duplicates: number, held: number }`.
   */
  processOperation(rawOp) {
    const op = normalizeOperation(rawOp);

    // Advance local Lamport clock on seeing any valid remote/local operation timestamp.
    if (this.onClockUpdate) {
      this.onClockUpdate(op.ts);
    }

    // 1. Duplicate check (already applied or already waiting in hold buffer).
    if (this.appliedOperations.has(op.id) || this.holdBuffer.has(op.id)) {
      this.appliedOperations.recordDuplicate();
      return {
        status: 'duplicate',
        appliedOps: [],
        duplicates: 1,
        held: 0,
      };
    }

    // Always record arrival in the version vector tracker so contiguous watermarks stay accurate.
    //Wait: should versionVector record arrival only when applied, or track received sequences?
    // Let's check: if an op is held because its `ref` hasn't arrived yet, once it IS applied
    // we record it in versionVector so `versionVector` reflects applied contiguous operations!

    // 2. Dependency check.
    if (!this.isDependencySatisfied(op)) {
      this.holdBuffer.enqueue(op);
      return {
        status: 'held',
        appliedOps: [],
        duplicates: 0,
        held: 1,
      };
    }

    // 3. Apply immediately and drain any held operations whose dependency is now satisfied.
    const appliedOps = [];
    this.#applyReadyOperation(op, appliedOps);
    this.#drainHoldBuffer(appliedOps);

    return {
      status: 'applied',
      appliedOps,
      duplicates: 0,
      held: 0,
    };
  }

  #applyReadyOperation(op, appliedOps) {
    const outcome =
      op.kind === 'ins' ? this.rgaList.integrateInsert(op) : this.rgaList.integrateDelete(op);

    if (!outcome.applied) {
      if (outcome.reason === 'duplicate') {
        this.appliedOperations.recordDuplicate();
      } else if (outcome.reason === 'missing_dependency') {
        this.holdBuffer.enqueue(op);
      }
      return;
    }

    this.appliedOperations.markApplied(op.id);
    this.versionVector?.record(op.id.site, op.id.seq);
    appliedOps.push(op);
  }

  #drainHoldBuffer(appliedOps) {
    let progressed = true;
    while (progressed && this.holdBuffer.size > 0) {
      progressed = false;
      const ready = this.holdBuffer.takeReadyOperations((candidate) =>
        this.isDependencySatisfied(candidate),
      );
      if (ready.length > 0) {
        progressed = true;
        // Sort ready operations deterministically by Lamport timestamp + site + seq
        ready.sort((a, b) => {
          if (a.ts !== b.ts) return a.ts - b.ts;
          if (a.id.site !== b.id.site) return a.id.site < b.id.site ? -1 : 1;
          return a.id.seq - b.id.seq;
        });
        for (const op of ready) {
          this.#applyReadyOperation(op, appliedOps);
        }
      }
    }
  }
}
