export const PREVIEW_LENGTH = 240;

export class DatabaseConflictError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'DatabaseConflictError';
  }
}

export function escapeLikePattern(value) {
  return String(value).replace(/[\\%_]/g, (char) => `\\${char}`);
}
