/** Helpers shared by every database adapter. */

/** Number of characters of document content returned as a preview in listings. */
export const PREVIEW_LENGTH = 240;

/** Raised by adapters when a unique / primary key constraint is violated. */
export class DatabaseConflictError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'DatabaseConflictError';
  }
}

/** Escapes LIKE wildcards so user input is matched literally (ESCAPE '\'). */
export function escapeLikePattern(value) {
  return String(value).replace(/[\\%_]/g, (char) => `\\${char}`);
}
