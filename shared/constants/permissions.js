export const PERMISSIONS = Object.freeze({
  OWNER: 'owner',
  EDIT: 'edit',
  VIEW: 'view',
});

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
