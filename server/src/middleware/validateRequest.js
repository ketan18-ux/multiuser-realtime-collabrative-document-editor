import { HttpError } from '../utils/httpError.js';

/**
 * Validates request parts against schema functions (see validators/schemas.js)
 * and stores the sanitised values on `req.validated`. Responds with 400 and a
 * per-field error map when validation fails.
 *
 *   router.post('/', validateRequest({ body: documentCreateSchema }), handler)
 */
export function validateRequest(schemas) {
  return (req, _res, next) => {
    const validated = {};
    const fieldErrors = {};
    for (const [part, schema] of Object.entries(schemas)) {
      // Express leaves req.body undefined when no JSON body was sent.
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
