import { ERROR_CODES } from '@collab-editor/shared/constants';

/** Error carrying an HTTP status and a machine-readable code; rendered by errorHandler. */
export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }

  static badRequest(message, fields) {
    return new HttpError(400, ERROR_CODES.VALIDATION_ERROR, message, fields ? { fields } : undefined);
  }

  static unauthorized(message = 'Authentication required.', code = ERROR_CODES.UNAUTHENTICATED) {
    return new HttpError(401, code, message);
  }

  static forbidden(message = 'You do not have permission to perform this action.') {
    return new HttpError(403, ERROR_CODES.FORBIDDEN, message);
  }

  static notFound(message = 'Resource not found.') {
    return new HttpError(404, ERROR_CODES.NOT_FOUND, message);
  }

  static conflict(message, code, fields) {
    return new HttpError(409, code, message, fields ? { fields } : undefined);
  }
}
