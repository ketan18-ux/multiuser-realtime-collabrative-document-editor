import { ERROR_CODES } from '@collab-editor/shared/constants';
import { HttpError } from '../utils/httpError.js';

export function notFoundHandler(req, _res, next) {
  next(HttpError.notFound(`Route ${req.method} ${req.originalUrl} not found.`));
}

export function errorHandler(error, req, res, _next) {
  let status = 500;
  let body = {
    code: ERROR_CODES.INTERNAL_ERROR,
    message: 'Something went wrong. Please try again.',
  };

  if (error instanceof HttpError) {
    status = error.status;
    body = { code: error.code, message: error.message, ...(error.details ?? {}) };
  } else if (error?.type === 'entity.too.large') {
    status = 413;
    body = { code: ERROR_CODES.PAYLOAD_TOO_LARGE, message: 'Request body is too large.' };
  } else if (error?.type === 'entity.parse.failed') {
    status = 400;
    body = { code: ERROR_CODES.VALIDATION_ERROR, message: 'Malformed JSON in request body.' };
  } else if (error?.message === 'Not allowed by CORS') {
    status = 403;
    body = { code: ERROR_CODES.FORBIDDEN, message: 'Origin not allowed.' };
  }

  if (status >= 500 && process.env.NODE_ENV !== 'test') {
    console.error(`[error] ${req.method} ${req.originalUrl}`, error);
  }

  res.status(status).json({ error: body });
}
