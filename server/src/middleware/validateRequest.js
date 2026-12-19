import { HttpError } from '../utils/httpError.js';

export function validateRequest(schemas) {
  return (req, _res, next) => {
    const validated = {};
    const fieldErrors = {};
    for (const [part, schema] of Object.entries(schemas)) {
      const { value, errors } = schema(req[part] ?? {});
      Object.assign(fieldErrors, errors);
      validated[part] = value;
    }
    if (Object.keys(fieldErrors).length > 0) {
      const first = Object.values(fieldErrors)[0];
      return next(HttpError.badRequest(first || 'Invalid request.', fieldErrors));
    }
    req.validated = validated;
    return next();
  };
}
