import {
  validateAndNormalizeOperation,
  MAX_BATCH_OPERATIONS,
} from '../../e3/operations/operationValidator.js';

export const PROTOCOL_VERSION = 1;
export const MAX_WS_MESSAGE_BYTES = 128 * 1024;

export const MESSAGE_TYPES = Object.freeze({
  JOIN_DOCUMENT: 'JOIN_DOCUMENT',
  LEAVE_DOCUMENT: 'LEAVE_DOCUMENT',
  DELTA: 'DELTA',
  SYNC_REQ: 'SYNC_REQ',
  SYNC_RESP: 'SYNC_RESP',
  ACK: 'ACK',
  DIGEST: 'DIGEST',
  ERROR: 'ERROR',
  CONNECTION_STATUS: 'CONNECTION_STATUS',
  PRESENCE: 'PRESENCE',
  PING: 'PING',
  PONG: 'PONG',
});

export const WS_ERROR_CODES = Object.freeze({
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  UNSUPPORTED_VERSION: 'UNSUPPORTED_VERSION',
  INVALID_OPERATION: 'INVALID_OPERATION',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

export class ProtocolError extends Error {
  constructor(code, message, { forMsgId = null } = {}) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
    this.forMsgId = forMsgId;
  }
}

let msgCounter = 0;
export function generateMessageId(prefix = 'msg') {
  msgCounter += 1;
  return `${prefix}-${Date.now()}-${msgCounter}`;
}

const utf8Encoder = new TextEncoder();

export function createEnvelope(
  type,
  { docId = null, msgId = generateMessageId(), payload = {}, v = PROTOCOL_VERSION } = {},
) {
  if (v !== PROTOCOL_VERSION) {
    throw new ProtocolError(
      WS_ERROR_CODES.UNSUPPORTED_VERSION,
      `Unsupported protocol version "${v}". Expected version ${PROTOCOL_VERSION}.`,
      { forMsgId: msgId },
    );
  }
  if (!Object.values(MESSAGE_TYPES).includes(type)) {
    throw new ProtocolError(WS_ERROR_CODES.INVALID_MESSAGE, `Unsupported message type "${type}".`, {
      forMsgId: msgId,
    });
  }
  if (typeof msgId !== 'string' || msgId.trim().length === 0 || msgId.length > 128) {
    throw new ProtocolError(
      WS_ERROR_CODES.INVALID_MESSAGE,
      'Message msgId must be a non-empty string (<= 128 chars).',
    );
  }

  const typesRequiringDocId = [
    MESSAGE_TYPES.JOIN_DOCUMENT,
    MESSAGE_TYPES.LEAVE_DOCUMENT,
    MESSAGE_TYPES.DELTA,
    MESSAGE_TYPES.SYNC_REQ,
    MESSAGE_TYPES.SYNC_RESP,
    MESSAGE_TYPES.ACK,
    MESSAGE_TYPES.DIGEST,
    MESSAGE_TYPES.PRESENCE,
  ];
  if (typesRequiringDocId.includes(type)) {
    if (typeof docId !== 'string' || docId.trim().length === 0 || docId.length > 128) {
      throw new ProtocolError(
        WS_ERROR_CODES.INVALID_MESSAGE,
        `Message type "${type}" requires a valid docId.`,
        { forMsgId: msgId },
      );
    }
  }

  const validatedPayload = validatePayloadByType(type, payload, msgId);

  return {
    v: PROTOCOL_VERSION,
    type,
    docId: docId ?? null,
    msgId,
    payload: validatedPayload,
  };
}

function validateVersionVectorObject(vv, msgId) {
  if (!vv || typeof vv !== 'object' || Array.isArray(vv)) {
    throw new ProtocolError(
      WS_ERROR_CODES.INVALID_MESSAGE,
      'Version vector must be a plain object mapping siteId -> maxSeq.',
      { forMsgId: msgId },
    );
  }
  const clean = {};
  for (const [site, seq] of Object.entries(vv)) {
    if (typeof site !== 'string' || site.length === 0 || site.length > 64) {
      throw new ProtocolError(
        WS_ERROR_CODES.INVALID_MESSAGE,
        `Invalid siteId "${site}" in version vector.`,
        { forMsgId: msgId },
      );
    }
    if (!Number.isInteger(seq) || seq < 0) {
      throw new ProtocolError(
        WS_ERROR_CODES.INVALID_MESSAGE,
        `Invalid sequence number for site "${site}" in version vector.`,
        { forMsgId: msgId },
      );
    }
    clean[site] = seq;
  }
  return clean;
}

function validatePayloadByType(type, payload, msgId) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ProtocolError(
      WS_ERROR_CODES.INVALID_MESSAGE,
      'Message payload must be a JSON object.',
      { forMsgId: msgId },
    );
  }

  switch (type) {
    case MESSAGE_TYPES.JOIN_DOCUMENT:
      return {
        serverId: payload.serverId || 'local',
        ...(payload.vv ? { vv: validateVersionVectorObject(payload.vv, msgId) } : {}),
      };

    case MESSAGE_TYPES.LEAVE_DOCUMENT:
      return {};

    case MESSAGE_TYPES.DELTA: {
      if (!Array.isArray(payload.ops) || payload.ops.length === 0) {
        throw new ProtocolError(
          WS_ERROR_CODES.INVALID_MESSAGE,
          'DELTA payload requires a non-empty "ops" array.',
          { forMsgId: msgId },
        );
      }
      if (payload.ops.length > MAX_BATCH_OPERATIONS) {
        throw new ProtocolError(
          WS_ERROR_CODES.PAYLOAD_TOO_LARGE,
          `DELTA batch size (${payload.ops.length}) exceeds maximum of ${MAX_BATCH_OPERATIONS}.`,
          { forMsgId: msgId },
        );
      }
      let normalizedOps;
      try {
        normalizedOps = payload.ops.map((op) => validateAndNormalizeOperation(op));
      } catch (err) {
        throw new ProtocolError(
          WS_ERROR_CODES.INVALID_OPERATION,
          err.message || 'Invalid operation in DELTA payload.',
          { forMsgId: msgId },
        );
      }
      return {
        siteId: payload.siteId || normalizedOps[0].id.site,
        ops: normalizedOps,
        ...(typeof payload.text === 'string' ? { text: payload.text } : {}),
        ...(payload.serverVV
          ? { serverVV: validateVersionVectorObject(payload.serverVV, msgId) }
          : {}),
      };
    }

    case MESSAGE_TYPES.SYNC_REQ:
      return {
        vv: validateVersionVectorObject(payload.vv ?? {}, msgId),
        serverId: payload.serverId || 'local',
      };

    case MESSAGE_TYPES.SYNC_RESP: {
      if (!Array.isArray(payload.ops)) {
        throw new ProtocolError(
          WS_ERROR_CODES.INVALID_MESSAGE,
          'SYNC_RESP payload requires an "ops" array.',
          { forMsgId: msgId },
        );
      }
      let normalizedOps;
      try {
        normalizedOps = payload.ops.map((op) => validateAndNormalizeOperation(op));
      } catch (err) {
        throw new ProtocolError(
          WS_ERROR_CODES.INVALID_OPERATION,
          err.message || 'Invalid operation in SYNC_RESP payload.',
          { forMsgId: msgId },
        );
      }
      return {
        ops: normalizedOps,
        serverVV: validateVersionVectorObject(payload.serverVV ?? {}, msgId),
        ...(typeof payload.fullText === 'string' ? { fullText: payload.fullText } : {}),
      };
    }

    case MESSAGE_TYPES.ACK:
      return {
        forMsgId: payload.forMsgId || null,
        acceptedOps: Array.isArray(payload.acceptedOps) ? payload.acceptedOps : [],
        vvAfter: validateVersionVectorObject(payload.vvAfter ?? {}, msgId),
        accepted: Number(payload.accepted ?? 0),
        duplicates: Number(payload.duplicates ?? 0),
      };

    case MESSAGE_TYPES.DIGEST:
      if (typeof payload.digest !== 'string' || !/^[a-f0-9]{16,128}$/i.test(payload.digest)) {
        throw new ProtocolError(
          WS_ERROR_CODES.INVALID_MESSAGE,
          'DIGEST payload requires a hex "digest" string.',
          { forMsgId: msgId },
        );
      }
      return {
        digest: payload.digest.toLowerCase(),
        ...(payload.vv ? { vv: validateVersionVectorObject(payload.vv, msgId) } : {}),
        ...(payload.serverVV
          ? { serverVV: validateVersionVectorObject(payload.serverVV, msgId) }
          : {}),
        ...(Number.isInteger(payload.opCount) && payload.opCount >= 0
          ? { opCount: payload.opCount }
          : {}),
        ...(typeof payload.converged === 'boolean' ? { converged: payload.converged } : {}),
        ...(typeof payload.forMsgId === 'string' ? { forMsgId: payload.forMsgId } : {}),
      };

    case MESSAGE_TYPES.ERROR:
      if (typeof payload.code !== 'string' || typeof payload.message !== 'string') {
        throw new ProtocolError(
          WS_ERROR_CODES.INVALID_MESSAGE,
          'ERROR payload requires "code" and "message" strings.',
          { forMsgId: msgId },
        );
      }
      return {
        code: payload.code,
        message: payload.message,
        forMsgId: payload.forMsgId ?? null,
      };

    case MESSAGE_TYPES.CONNECTION_STATUS:
      return {
        status: payload.status || 'connected',
        permission: payload.permission || null,
        serverId: payload.serverId || 'local',
        ...(payload.serverVV
          ? { serverVV: validateVersionVectorObject(payload.serverVV, msgId) }
          : {}),
        ...(Array.isArray(payload.collaborators) ? { collaborators: payload.collaborators } : {}),
      };

    case MESSAGE_TYPES.PRESENCE: {
      const cursor =
        payload.cursor &&
        typeof payload.cursor === 'object' &&
        Number.isInteger(payload.cursor.anchor) &&
        payload.cursor.anchor >= 0 &&
        Number.isInteger(payload.cursor.head) &&
        payload.cursor.head >= 0
          ? { anchor: payload.cursor.anchor, head: payload.cursor.head }
          : null;
      return {
        userId: payload.userId || null,
        displayName: payload.displayName || null,
        status: payload.status || 'online',
        ...(cursor ? { cursor } : {}),
        collaborators: Array.isArray(payload.collaborators) ? payload.collaborators : [],
      };
    }

    case MESSAGE_TYPES.PING:
    case MESSAGE_TYPES.PONG:
      return {
        t: typeof payload.t === 'number' ? payload.t : Date.now(),
      };

    default:
      return payload;
  }
}

export function encodeMessage(type, options = {}) {
  const envelope = createEnvelope(type, options);
  const serialized = JSON.stringify(envelope);
  const byteLength = utf8Encoder.encode(serialized).length;
  if (byteLength > MAX_WS_MESSAGE_BYTES) {
    throw new ProtocolError(
      WS_ERROR_CODES.PAYLOAD_TOO_LARGE,
      `Message size (${byteLength} bytes) exceeds maximum of ${MAX_WS_MESSAGE_BYTES} bytes.`,
      { forMsgId: envelope.msgId },
    );
  }
  return serialized;
}

export function decodeMessage(rawFrame, { maxBytes = MAX_WS_MESSAGE_BYTES } = {}) {
  let rawString = rawFrame;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(rawFrame)) {
    if (rawFrame.byteLength > maxBytes) {
      throw new ProtocolError(
        WS_ERROR_CODES.PAYLOAD_TOO_LARGE,
        `Incoming frame (${rawFrame.byteLength} bytes) exceeds limit of ${maxBytes} bytes.`,
      );
    }
    rawString = rawFrame.toString('utf8');
  } else if (rawFrame instanceof ArrayBuffer || ArrayBuffer.isView(rawFrame)) {
    const view =
      rawFrame instanceof ArrayBuffer
        ? new Uint8Array(rawFrame)
        : new Uint8Array(rawFrame.buffer, rawFrame.byteOffset, rawFrame.byteLength);
    if (view.byteLength > maxBytes) {
      throw new ProtocolError(
        WS_ERROR_CODES.PAYLOAD_TOO_LARGE,
        `Incoming frame (${view.byteLength} bytes) exceeds limit of ${maxBytes} bytes.`,
      );
    }
    rawString = new TextDecoder().decode(view);
  }

  let parsed = rawString;
  if (typeof rawString === 'string') {
    const byteLength = utf8Encoder.encode(rawString).length;
    if (byteLength > maxBytes) {
      throw new ProtocolError(
        WS_ERROR_CODES.PAYLOAD_TOO_LARGE,
        `Incoming message (${byteLength} bytes) exceeds limit of ${maxBytes} bytes.`,
      );
    }
    try {
      parsed = JSON.parse(rawString);
    } catch {
      throw new ProtocolError(
        WS_ERROR_CODES.INVALID_MESSAGE,
        'Malformed JSON in WebSocket message.',
      );
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProtocolError(
      WS_ERROR_CODES.INVALID_MESSAGE,
      'WebSocket message must be a JSON object.',
    );
  }

  return createEnvelope(parsed.type, {
    v: parsed.v,
    docId: parsed.docId,
    msgId: parsed.msgId || generateMessageId('recv'),
    payload: parsed.payload ?? {},
  });
}
