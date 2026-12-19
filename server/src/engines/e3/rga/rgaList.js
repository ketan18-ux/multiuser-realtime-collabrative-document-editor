import { RgaNode, HEAD_KEY, opKey, isHeadRef, compareRgaOrder } from './rgaNode.js';

export class RgaList {
  constructor() {
    this.head = RgaNode.createHead();
    this.tail = this.head;
    this.nodeMap = new Map([[HEAD_KEY, this.head]]);
    this.visibleCount = 0;
  }

  hasNode(id) {
    if (isHeadRef(id)) return true;
    return this.nodeMap.has(opKey(id));
  }

  getNode(id) {
    if (isHeadRef(id)) return this.head;
    return this.nodeMap.get(opKey(id)) || null;
  }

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

    let current = anchor;
    while (current.next !== null && compareRgaOrder(current.next, newNode) > 0) {
      current = current.next;
    }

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
    throw new RangeError(
      `Visible index ${visibleIndex} is out of bounds (length ${this.visibleCount}).`,
    );
  }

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

  getTotalNodeCount() {
    return this.nodeMap.size - 1;
  }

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
