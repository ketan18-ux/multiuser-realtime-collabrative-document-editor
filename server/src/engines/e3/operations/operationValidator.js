import { HEAD_SITE, HEAD_SEQ, isHeadRef } from '../rga/rgaNode.js';

export const MAX_SITE_ID_LENGTH = 64;
export const MAX_OPERATION_BYTES = 512;
export const MAX_BATCH_OPERATIONS = 200;

export class OperationValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'OperationValidationError';
    this.code = 'INVALID_OPERATION';
    this.details = details;
  }
}

export function normalizeKind(kind) {
  if (kind === 'ins' || kind === 'insert') return 'ins';
  if (kind === 'del' || kind === 'delete') return 'del';
  return null;
}

export function isValidSiteId(site) {
  return (
    typeof site === 'string' &&
    site.length >= 1 &&
    site.length <= MAX_SITE_ID_LENGTH &&
    !/\s/.test(site) &&
    !/[\x00-\x1F\x7F]/.test(site)
  );
}

export function isSupportedChar(ch) {
  if (typeof ch !== 'string' || ch.length === 0) return false;
  const codePoints = Array.from(ch);
  if (codePoints.length !== 1) return false;
  const code = codePoints[0].codePointAt(0);

  if (code < 32 && code !== 9 && code !== 10 && code !== 13) return false;
  if (code === 127) return false;

  if (code >= 0xd800 && code <= 0xdfff) return false;
  return true;
}

export function sanitizeDocumentText(text) {
  if (typeof text !== 'string') {
    throw new OperationValidationError('Document text must be a string.');
  }

  return text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

export function validateAndNormalizeOperation(rawOp, { maxBytes = MAX_OPERATION_BYTES } = {}) {
  if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
    throw new OperationValidationError('Operation must be a non-null object.');
  }

  const serializedBytes = new TextEncoder().encode(JSON.stringify(rawOp)).length;
  if (serializedBytes > maxBytes) {
    throw new OperationValidationError(
      `Operation exceeds maximum size of ${maxBytes} bytes (got ${serializedBytes} bytes).`,
    );
  }

  const kind = normalizeKind(rawOp.kind);
  if (!kind) {
    throw new OperationValidationError(
      `Invalid operation kind "${rawOp.kind}". Must be "insert"/"ins" or "delete"/"del".`,
    );
  }

  const id = rawOp.id;
  if (!id || typeof id !== 'object') {
    throw new OperationValidationError('Operation id must be an object { site, seq }.');
  }
  if (!isValidSiteId(id.site)) {
    throw new OperationValidationError('Operation id.site must be a valid site ID (1..64 chars).');
  }
  if (!Number.isInteger(id.seq) || id.seq < 1) {
    throw new OperationValidationError('Operation id.seq must be an integer >= 1.');
  }

  if (!Number.isInteger(rawOp.ts) || rawOp.ts < 1) {
    throw new OperationValidationError('Operation ts (Lamport timestamp) must be an integer >= 1.');
  }

  const rawRef = rawOp.ref !== undefined ? rawOp.ref : (rawOp.target ?? null);
  let normalizedRef = null;

  if (rawRef !== null && rawRef !== undefined) {
    if (typeof rawRef !== 'object' || Array.isArray(rawRef)) {
      throw new OperationValidationError('Operation ref must be null or { site, seq }.');
    }
    if (rawRef.seq === 0) {
      if (kind === 'del') {
        throw new OperationValidationError('Delete operation cannot target the document head.');
      }
      if (rawRef.site !== undefined && !isValidSiteId(rawRef.site)) {
        throw new OperationValidationError('Operation ref.site must be a valid site ID.');
      }
      normalizedRef = null;
    } else {
      if (!isValidSiteId(rawRef.site)) {
        throw new OperationValidationError('Operation ref.site must be a valid site ID.');
      }
      if (!Number.isInteger(rawRef.seq) || rawRef.seq < 1) {
        throw new OperationValidationError('Operation ref.seq must be an integer >= 1.');
      }
      normalizedRef = { site: rawRef.site, seq: rawRef.seq };
    }
  } else if (kind === 'del') {
    throw new OperationValidationError('Delete operation must specify a target ref { site, seq }.');
  }

  if (kind === 'ins') {
    if (!isSupportedChar(rawOp.ch)) {
      throw new OperationValidationError(
        'Insert operation must contain exactly one supported character in "ch".',
      );
    }
    return {
      id: { site: id.site, seq: id.seq },
      ts: rawOp.ts,
      kind: 'ins',
      ref: normalizedRef,
      ch: rawOp.ch,
    };
  }

  if (rawOp.ch !== undefined && rawOp.ch !== null) {
    throw new OperationValidationError(
      'Delete operation must not contain a character payload "ch".',
    );
  }

  return {
    id: { site: id.site, seq: id.seq },
    ts: rawOp.ts,
    kind: 'del',
    ref: normalizedRef,
  };
}

export function normalizeOperation(rawOp, options) {
  return validateAndNormalizeOperation(rawOp, options);
}

export function toCanonicalPromptOperation(op) {
  const normalized = validateAndNormalizeOperation(op);
  const headRef = { site: normalized.id.site || HEAD_SITE, seq: HEAD_SEQ };
  const result = {
    id: { ...normalized.id },
    ts: normalized.ts,
    kind: normalized.kind === 'ins' ? 'insert' : 'delete',
    ref: isHeadRef(normalized.ref) ? headRef : { ...normalized.ref },
  };
  if (normalized.kind === 'ins') {
    result.ch = normalized.ch;
  }
  return result;
}
