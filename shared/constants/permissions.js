/**
 * Document permission levels.
 *  - `owner` is implicit for documents.owner_id (never stored in document_members).
 *  - `edit` / `view` are stored in document_members.permission_level.
 */
export const PERMISSIONS = Object.freeze({
  OWNER: 'owner',
  EDIT: 'edit',
  VIEW: 'view',
});

/** Values allowed in document_members.permission_level. */
export const MEMBER_PERMISSIONS = Object.freeze([PERMISSIONS.EDIT, PERMISSIONS.VIEW]);

export function canReadDocument(permission) {
  return Object.values(PERMISSIONS).includes(permission);
}

export function canEditDocument(permission) {
  return permission === PERMISSIONS.OWNER || permission === PERMISSIONS.EDIT;
}

export function canDeleteDocument(permission) {
  return permission === PERMISSIONS.OWNER;
}
