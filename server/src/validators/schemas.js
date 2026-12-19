import {
  normalizeEmail,
  normalizeName,
  validateName,
  validateEmail,
  validatePassword,
  validateLogin,
  validateDocumentTitle,
  validateDocumentContent,
} from '@collab-editor/shared/validation';

/**
 * Request schemas used with the validateRequest middleware. Each schema
 * receives the raw input and returns `{ value, errors }`, where `value`
 * contains only the whitelisted, normalised fields.
 */

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const result = (value, errors) => ({ value, errors });

export const registerSchema = (body) => {
  if (!isPlainObject(body)) return result({}, { _body: 'Expected a JSON object.' });
  const errors = {};
  const nameError = validateName(body.name);
  if (nameError) errors.name = nameError;
  const emailError = validateEmail(body.email);
  if (emailError) errors.email = emailError;
  const passwordError = validatePassword(body.password);
  if (passwordError) errors.password = passwordError;
  return result(
    { name: normalizeName(body.name), email: normalizeEmail(body.email), password: body.password },
    errors,
  );
};

export const loginSchema = (body) => {
  if (!isPlainObject(body)) return result({}, { _body: 'Expected a JSON object.' });
  const errors = validateLogin(body);
  if (body.remember !== undefined && typeof body.remember !== 'boolean') {
    errors.remember = 'remember must be a boolean.';
  }
  return result(
    { email: normalizeEmail(body.email), password: body.password, remember: body.remember === true },
    errors,
  );
};

export const profileUpdateSchema = (body) => {
  if (!isPlainObject(body)) return result({}, { _body: 'Expected a JSON object.' });
  const errors = {};
  const nameError = validateName(body.name);
  if (nameError) errors.name = nameError;
  return result({ name: normalizeName(body.name) }, errors);
};

function collectDocumentFields(body, { requireAll = false, requireAny = false } = {}) {
  const errors = {};
  const value = {};
  for (const [field, validate, normalise] of [
    ['title', validateDocumentTitle, (v) => v.trim()],
    ['content', validateDocumentContent, (v) => v],
  ]) {
    if (body[field] === undefined) {
      if (requireAll) errors[field] = `${field[0].toUpperCase()}${field.slice(1)} is required.`;
      continue;
    }
    const error = validate(body[field]);
    if (error) errors[field] = error;
    else value[field] = normalise(body[field]);
  }
  if (Array.isArray(body.ops)) {
    value.ops = body.ops;
  }
  if (requireAny && Object.keys(errors).length === 0 && Object.keys(value).length === 0) {
    errors._body = 'Provide at least one of: title, content.';
  }
  return result(value, errors);
}

export const documentCreateSchema = (body = {}) => {
  if (!isPlainObject(body)) return result({}, { _body: 'Expected a JSON object.' });
  return collectDocumentFields(body);
};

/** PUT replaces the editable representation: title and content are both required. */
export const documentReplaceSchema = (body) => {
  if (!isPlainObject(body)) return result({}, { _body: 'Expected a JSON object.' });
  return collectDocumentFields(body, { requireAll: true });
};

/** PATCH updates any subset of title/content. */
export const documentPatchSchema = (body) => {
  if (!isPlainObject(body)) return result({}, { _body: 'Expected a JSON object.' });
  return collectDocumentFields(body, { requireAny: true });
};

export const documentListQuerySchema = (query) => {
  const errors = {};
  const value = {};
  if (query.search !== undefined) {
    if (typeof query.search !== 'string' || query.search.length > 200) {
      errors.search = 'search must be a string of at most 200 characters.';
    } else if (query.search.trim()) {
      value.search = query.search.trim();
    }
  }
  value.limit = 200;
  if (query.limit !== undefined) {
    const limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      errors.limit = 'limit must be an integer between 1 and 500.';
    } else {
      value.limit = limit;
    }
  }
  return result(value, errors);
};
