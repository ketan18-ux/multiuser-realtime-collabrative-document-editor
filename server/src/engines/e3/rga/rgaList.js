import { RgaNode, HEAD_KEY, opKey, isHeadRef, compareRgaOrder } from './rgaNode.js';

/**
 * Doubly Linked List + HashMap backing the Replicated Growable Array (RGA).
 *
 * - `head`: sentinel node representing the start of the document.
 * - `nodeMap`: Map<"site:seq", RgaNode> for O(1) lookup by operation ID.
 * - Tombstones (`node.deleted = true`) remain in the list and map so concurrent
 *   or delayed operations referencing a deleted character still resolve their anchor.
 */
export class RgaList {
  constructor() {
    this.head = RgaNode.createHead();
    this.tail = this.head;
    this.nodeMap = new Map([[HEAD_KEY, this.head]]);
    this.visibleCount = 0;
  }

  /**
   * Returns true if the node with `{ site, seq }` exists in the list.
   */
  hasNode(id) {
    if (isHeadRef(id)) return true;
    return this.nodeMap.has(opKey(id));
  }

  /**
   * Retrieves a node by `{ site, seq }` (or the head sentinel if `isHeadRef(id)`).
   */
  getNode(id) {
    if (isHeadRef(id)) return this.head;
    return this.nodeMap.get(opKey(id)) || null;
  }

  /**
   * Integrates an insert operation into the doubly linked list using deterministic
   * RGA ordering (`compareRgaOrder`).
   *
   * Returns `{ applied: boolean, node: RgaNode | null, reason?: string, visibleIndex?: number }`.
   */
  integrateInsert(op) {
    const key = opKey(op.id);
    if (this.nodeMap.has(key)) {
      return { applied: false, node: this.nodeMap.get(key), reason: 'duplicate' };
    }

    const anchor = this.getNode(op.ref);
    if (!anchor) {
      return { applied: false, node: null, reason: 'missing_dependency' };
    }

    const newNode = new RgaNode({
      id: op.id,
      ts: op.ts,
      ch: op.ch,
      deleted: false,
    });

    // Scan right from anchor while the next node has higher RGA priority than newNode.
    let current = anchor;
    while (current.next !== null && compareRgaOrder(current.next, newNode) > 0) {
      current = current.next;
    }

    // Splice newNode immediately after `current` in the doubly linked list.
    const nextNode = current.next;
    newNode.prev = current;
    newNode.next = nextNode;
    current.next = newNode;
    if (nextNode) {
      nextNode.prev = newNode;
    } else {
      this.tail = newNode;
    }

    this.nodeMap.set(key, newNode);
    this.visibleCount += 1;

    return { applied: true, node: newNode };
  }

  /**
   * Integrates a delete operation by marking its target node as a tombstone.
   *
   * Returns `{ applied: boolean, node: RgaNode | null, wasVisible?: boolean, reason?: string }`.
   */
  integrateDelete(op) {
    const targetRef = op.ref || op.target;
    if (!targetRef || isHeadRef(targetRef)) {
      return { applied: false, node: null, reason: 'invalid_target' };
    }

    const targetNode = this.getNode(targetRef);
    if (!targetNode) {
      return { applied: false, node: null, reason: 'missing_dependency' };
    }

    const wasVisible = !targetNode.deleted;
    if (wasVisible) {
      targetNode.deleted = true;
      this.visibleCount -= 1;
    }

    return { applied: true, node: targetNode, wasVisible };
  }

  /**
   * Finds the visible node at 0-based `visibleIndex`.
   * If `visibleIndex === -1`, returns `this.head`.
   */
  getVisibleNodeAt(visibleIndex) {
    if (visibleIndex < 0) return this.head;
    let index = 0;
    let cur = this.head.next;
    while (cur !== null) {
      if (!cur.deleted) {
        if (index === visibleIndex) return cur;
        index += 1;
      }
      cur = cur.next;
    }
    throw new RangeError(`Visible index ${visibleIndex} is out of bounds (length ${this.visibleCount}).`);
  }

  /**
   * Returns an array of visible nodes in the half-open range `[fromIndex, toIndex)`.
   */
  getVisibleNodesInRange(fromIndex, toIndex) {
    if (fromIndex < 0 || toIndex < fromIndex || toIndex > this.visibleCount) {
      throw new RangeError(
        `Range [${fromIndex}, ${toIndex}) is out of bounds (length ${this.visibleCount}).`,
      );
    }
    if (fromIndex === toIndex) return [];
    const nodes = [];
    let index = 0;
    let cur = this.head.next;
    while (cur !== null && index < toIndex) {
      if (!cur.deleted) {
        if (index >= fromIndex) {
          nodes.push(cur);
        }
        index += 1;
      }
      cur = cur.next;
    }
    return nodes;
  }

  /**
   * Computes the 0-based visible offset of a node in the current document.
   * For a tombstoned node, returns the visible offset where it was located.
   */
  getVisibleIndexOfNode(targetNode) {
    let index = 0;
    let cur = this.head.next;
    while (cur !== null) {
      if (cur === targetNode) return index;
      if (!cur.deleted) index += 1;
      cur = cur.next;
    }
    return -1;
  }

  /**
   * Materializes the visible document text (excluding tombstones).
   */
  getText() {
    const chars = [];
    let cur = this.head.next;
    while (cur !== null) {
      if (!cur.deleted) {
        chars.push(cur.ch);
      }
      cur = cur.next;
    }
    return chars.join('');
  }

  /**
   * Returns total number of character nodes (visible + tombstones), excluding head sentinel.
   */
  getTotalNodeCount() {
    return this.nodeMap.size - 1;
  }

  /**
   * Iterates all non-head nodes in sequence order (useful for debugging and snapshots).
   */
  toArray({ includeTombstones = true } = {}) {
    const result = [];
    let cur = this.head.next;
    while (cur !== null) {
      if (includeTombstones || !cur.deleted) {
        result.push({
          id: { ...cur.id },
          ts: cur.ts,
          ch: cur.ch,
          deleted: cur.deleted,
        });
      }
      cur = cur.next;
    }
    return result;
  }
}
