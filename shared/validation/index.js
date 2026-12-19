import {
  NAME_MIN_LENGTH,
  NAME_MAX_LENGTH,
  EMAIL_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  DOCUMENT_TITLE_MAX_LENGTH,
  DOCUMENT_CONTENT_MAX_LENGTH,
} from '../constants/limits.js';

/**
 * Pure validation helpers. Each validator returns `null` when the value is
 * valid, or a human readable error message otherwise.
 */

// Pragmatic email check: one "@", no whitespace, a dot-separated domain with a TLD.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[A-Za-z]{2,}$/;

export function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function normalizeName(name) {
  return typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
}

export function validateName(name) {
  if (typeof name !== 'string' || normalizeName(name).length === 0) {
    return 'Full name is required.';
  }
  const value = normalizeName(name);
  if (value.length < NAME_MIN_LENGTH) {
    return `Name must be at least ${NAME_MIN_LENGTH} characters.`;
  }
  if (value.length > NAME_MAX_LENGTH) {
    return `Name must be at most ${NAME_MAX_LENGTH} characters.`;
  }
  return null;
}

export function validateEmail(email) {
  if (typeof email !== 'string' || email.trim().length === 0) {
    return 'Email address is required.';
  }
  const value = normalizeEmail(email);
  if (value.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(value)) {
    return 'Enter a valid email address.';
  }
  return null;
}

/** Individual password rules, exposed so the UI can render a checklist. */
export const PASSWORD_RULES = Object.freeze([
  {
    id: 'length',
    label: `At least ${PASSWORD_MIN_LENGTH} characters`,
    test: (value) => value.length >= PASSWORD_MIN_LENGTH,
  },
  { id: 'lowercase', label: 'One lowercase letter', test: (value) => /[a-z]/.test(value) },
  { id: 'uppercase', label: 'One uppercase letter', test: (value) => /[A-Z]/.test(value) },
  { id: 'number', label: 'One number', test: (value) => /\d/.test(value) },
]);

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Password is required.';
  }
  // bcrypt truncates input after 72 bytes, so reject longer passwords explicitly.
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} bytes.`;
  }
  const failed = PASSWORD_RULES.filter((rule) => !rule.test(password));
  if (failed.length > 0) {
    return `Password must contain: ${failed.map((rule) => rule.label.toLowerCase()).join(', ')}.`;
  }
  return null;
}

/** Returns a 0-4 score used by the password strength meter. */
export function getPasswordStrength(password) {
  if (typeof password !== 'string' || password.length === 0) return 0;
  const passed = PASSWORD_RULES.filter((rule) => rule.test(password)).length;
  if (passed < PASSWORD_RULES.length) return Math.max(0, passed - 1); // 0-2: does not meet policy
  const isLong = password.length >= 12;
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  return isLong || hasSymbol ? 4 : 3;
}

export function validateDocumentTitle(title) {
  if (typeof title !== 'string') {
    return 'Title must be a string.';
  }
  const value = title.trim();
  if (value.length === 0) {
    return 'Title is required.';
  }
  if (value.length > DOCUMENT_TITLE_MAX_LENGTH) {
    return `Title must be at most ${DOCUMENT_TITLE_MAX_LENGTH} characters.`;
  }
  return null;
}

export function validateDocumentContent(content) {
  if (typeof content !== 'string') {
    return 'Content must be a string.';
  }
  if (content.length > DOCUMENT_CONTENT_MAX_LENGTH) {
    return `Content must be at most ${DOCUMENT_CONTENT_MAX_LENGTH.toLocaleString('en-US')} characters.`;
  }
  return null;
}

/**
 * Validates the registration payload. Returns an object mapping field names
 * to error messages (empty object when valid).
 */
export function validateRegistration({ name, email, password, confirmPassword } = {}, options = {}) {
  const errors = {};
  const nameError = validateName(name);
  if (nameError) errors.name = nameError;
  const emailError = validateEmail(email);
  if (emailError) errors.email = emailError;
  const passwordError = validatePassword(password);
  if (passwordError) errors.password = passwordError;
  if (options.requireConfirmation) {
    if (typeof confirmPassword !== 'string' || confirmPassword.length === 0) {
      errors.confirmPassword = 'Please confirm your password.';
    } else if (confirmPassword !== password) {
      errors.confirmPassword = 'Passwords do not match.';
    }
  }
  return errors;
}

export function validateLogin({ email, password } = {}) {
  const errors = {};
  const emailError = validateEmail(email);
  if (emailError) errors.email = emailError;
  if (typeof password !== 'string' || password.length === 0) {
    errors.password = 'Password is required.';
  }
  return errors;
}
