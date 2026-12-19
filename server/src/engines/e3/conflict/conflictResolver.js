import { isHeadRef } from '../rga/rgaNode.js';
import { normalizeOperation } from '../operations/operationValidator.js';

export class ConflictResolver {
  constructor({ rgaList, appliedOperations, holdBuffer, versionVector, onClockUpdate }) {
    this.rgaList = rgaList;
    this.appliedOperations = appliedOperations;
    this.holdBuffer = holdBuffer;
    this.versionVector = versionVector;
    this.onClockUpdate = onClockUpdate;
  }

  isDependencySatisfied(op) {
    if (op.kind === 'ins') {
      return isHeadRef(op.ref) || this.rgaList.hasNode(op.ref);
    }

    return !isHeadRef(op.ref) && this.rgaList.hasNode(op.ref);
  }

  processOperation(rawOp) {
    const op = normalizeOperation(rawOp);

    if (this.onClockUpdate) {
      this.onClockUpdate(op.ts);
    }

    if (this.appliedOperations.has(op.id) || this.holdBuffer.has(op.id)) {
      this.appliedOperations.recordDuplicate();
      return {
        status: 'duplicate',
        appliedOps: [],
        duplicates: 1,
        held: 0,
      };
    }

    if (!this.isDependencySatisfied(op)) {
      this.holdBuffer.enqueue(op);
      return {
        status: 'held',
        appliedOps: [],
        duplicates: 0,
        held: 1,
      };
    }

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
