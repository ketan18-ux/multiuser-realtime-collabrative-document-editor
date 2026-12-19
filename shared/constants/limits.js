/**
 * Limits and rules shared by the client (form validation) and the server
 * (request validation). Keeping them in one place guarantees that both sides
 * enforce exactly the same policy.
 */

export const APP_NAME = 'CollabDocs';
export const APP_TAGLINE = 'Write together, even when the network does not cooperate';

export const NAME_MIN_LENGTH = 2;
export const NAME_MAX_LENGTH = 80;

export const EMAIL_MAX_LENGTH = 254;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 72; // bcrypt only uses the first 72 bytes

export const DOCUMENT_TITLE_MAX_LENGTH = 200;
export const DOCUMENT_DEFAULT_TITLE = 'Untitled document';
/** Maximum stored document size (characters). Requests are also capped by body size. */
export const DOCUMENT_CONTENT_MAX_LENGTH = 1_000_000;
