import {
  DOCUMENT_DEFAULT_TITLE,
  PERMISSIONS,
  canEditDocument,
  canDeleteDocument,
} from '@collab-editor/shared/constants';
import { HttpError } from '../utils/httpError.js';
import { newId, isUuid } from '../utils/ids.js';
import { RgaEngine } from '../engines/e3/rga/rgaEngine.js';

export function createDocumentService({ db }) {
  async function getAccessibleDocument(userId, documentId) {
    if (!isUuid(documentId)) throw HttpError.notFound('Document not found.');
    const document = await db.documents.findByIdForUser(documentId, userId);
    if (!document || !document.permission) throw HttpError.notFound('Document not found.');
    return document;
  }

  async function listDocuments(userId, { search, limit } = {}) {
    return db.documents.listForUser(userId, { search: search || null, limit });
  }

  async function createDocument(userId, { title, content } = {}) {
    return db.documents.create({
      id: newId(),
      ownerId: userId,
      title: title || DOCUMENT_DEFAULT_TITLE,
      content: content ?? '',
    });
  }

  function formatMembersList(document, dbMembers = []) {
    const ownerEntry = {
      userId: document.ownerId,
      name: document.ownerName || 'Owner',
      permissionLevel: 'owner',
    };
    const seen = new Set([document.ownerId]);
    const combined = [ownerEntry];
    for (const m of dbMembers) {
      if (!seen.has(m.userId)) {
        seen.add(m.userId);
        combined.push({
          id: m.id,
          userId: m.userId,
          name: m.name,
          email: m.email,
          permissionLevel: m.permissionLevel,
        });
      }
    }
    return combined;
  }

  async function attachMembers(document) {
    if (!document || !db.members?.listForDocument) return document;
    try {
      const dbMembers = await db.members.listForDocument(document.id);
      return { ...document, members: formatMembersList(document, dbMembers) };
    } catch {
      return document;
    }
  }

  async function enrichDocument(document, { preloadedOps = null, preloadedVV = null } = {}) {
    if (!document) return document;
    try {
      const [dbMembers, rawOps, rawVV] = await Promise.all([
        db.members?.listForDocument ? db.members.listForDocument(document.id) : Promise.resolve([]),
        preloadedOps !== null
          ? Promise.resolve(preloadedOps)
          : db.ops?.listForDocument
            ? db.ops.listForDocument(document.id)
            : Promise.resolve([]),
        preloadedVV !== null
          ? Promise.resolve(preloadedVV)
          : db.versionVectors?.getForDocument
            ? db.versionVectors.getForDocument(document.id)
            : Promise.resolve({}),
      ]);

      let ops = rawOps;
      let versionVector = rawVV;
      const targetContent = typeof document.content === 'string' ? document.content : '';
      if (ops.length === 0 && targetContent.length > 0 && db.ops?.appendBatch) {
        const seedEngine = new RgaEngine({ docId: document.id });
        const seedOps = seedEngine.seedFromText(targetContent);
        if (seedOps.length > 0) {
          const seeded = await db.ops.appendBatch(document.id, seedOps);
          ops = seedOps;
          versionVector = seeded.versionVector || versionVector;
        }
      }

      return {
        ...document,
        members: formatMembersList(document, dbMembers),
        ops,
        versionVector,
      };
    } catch {
      return document;
    }
  }

  async function getDocument(userId, documentId) {
    const document = await getAccessibleDocument(userId, documentId);
    return enrichDocument(document);
  }

  async function updateDocument(userId, documentId, changes) {
    const document = await getAccessibleDocument(userId, documentId);
    if (!canEditDocument(document.permission)) {
      throw HttpError.forbidden('You have read-only access to this document.');
    }

    const { ops: incomingOps, ...docChanges } = changes;
    let preloadedOps = null;
    let preloadedVV = null;

    if (Array.isArray(incomingOps) && incomingOps.length > 0 && db.ops?.appendBatch) {
      let existingOps = await db.ops.listForDocument(documentId);
      const opsToInsert = [];

      if (
        existingOps.length === 0 &&
        typeof document.content === 'string' &&
        document.content.length > 0
      ) {
        const seedEngine = new RgaEngine({ docId: documentId });
        const seedOps = seedEngine.seedFromText(document.content);
        opsToInsert.push(...seedOps);
        existingOps = [...seedOps];
      }

      const existingKeys = new Set(existingOps.map((o) => `${o.id.site}:${o.id.seq}`));
      const newIncoming = [];
      for (const op of incomingOps) {
        const key = `${op?.id?.site}:${op?.id?.seq}`;
        if (op?.id?.site && !existingKeys.has(key)) {
          existingKeys.add(key);
          opsToInsert.push(op);
          newIncoming.push(op);
        }
      }

      if (opsToInsert.length > 0) {
        const appendRes = await db.ops.appendBatch(documentId, opsToInsert);
        preloadedVV = appendRes.versionVector || null;
      }

      const allOps = [...existingOps, ...newIncoming];
      const mergedEngine = new RgaEngine({ docId: documentId });
      mergedEngine.applyOperations(allOps, { enforceMaxBatch: false });
      docChanges.content = mergedEngine.getText();
      preloadedOps = allOps;
      if (!preloadedVV) {
        preloadedVV = mergedEngine.getVersionVectorObject();
      }
    }

    const updated = await db.documents.update(documentId, docChanges, { userId });
    return enrichDocument(updated, { preloadedOps, preloadedVV });
  }

  async function listMembers(userId, documentId) {
    const document = await getAccessibleDocument(userId, documentId);
    const enriched = await attachMembers(document);
    return enriched.members || [];
  }

  async function addMember(userId, documentId, { email, permissionLevel = 'edit' } = {}) {
    const document = await getAccessibleDocument(userId, documentId);
    if (!canEditDocument(document.permission)) {
      throw HttpError.forbidden('You do not have permission to add collaborators.');
    }
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalizedEmail) {
      throw HttpError.badRequest('Collaborator email is required.');
    }
    const perm = permissionLevel === 'view' ? 'view' : 'edit';
    const targetUser = await db.users.findByEmail(normalizedEmail);
    if (!targetUser) {
      throw HttpError.notFound(`No registered user found with email "${normalizedEmail}".`);
    }
    if (targetUser.id === document.ownerId) {
      const enriched = await attachMembers(document);
      return enriched.members || [];
    }
    try {
      await db.members.add({
        id: newId(),
        documentId,
        userId: targetUser.id,
        permissionLevel: perm,
      });
    } catch {}
    const enriched = await attachMembers(document);
    return enriched.members || [];
  }

  async function updateMemberPermission(
    userId,
    documentId,
    targetUserId,
    { permissionLevel } = {},
  ) {
    const document = await getAccessibleDocument(userId, documentId);
    if (document.permission !== PERMISSIONS.OWNER) {
      throw HttpError.forbidden('Only the owner can change collaborator permissions.');
    }
    if (targetUserId === document.ownerId) {
      throw HttpError.badRequest('Cannot change the owner permission.');
    }
    const perm = permissionLevel === 'view' ? 'view' : 'edit';
    const updated = await db.members.updatePermission({
      documentId,
      userId: targetUserId,
      permissionLevel: perm,
    });
    if (!updated) {
      throw HttpError.notFound('Collaborator not found on this document.');
    }
    const enriched = await attachMembers(document);
    return enriched.members || [];
  }

  async function removeMember(userId, documentId, targetUserId) {
    const document = await getAccessibleDocument(userId, documentId);
    const isSelf = userId === targetUserId;
    if (document.permission !== PERMISSIONS.OWNER && !isSelf) {
      throw HttpError.forbidden('Only the owner can remove collaborators.');
    }
    if (targetUserId === document.ownerId) {
      throw HttpError.badRequest('Cannot remove the document owner.');
    }
    const removed = await db.members.remove({ documentId, userId: targetUserId });
    if (!removed) {
      throw HttpError.notFound('Collaborator not found on this document.');
    }
    const enriched = await attachMembers(document);
    return enriched.members || [];
  }

  async function listSnapshots(userId, documentId) {
    await getAccessibleDocument(userId, documentId);
    return db.snapshots.listForDocument(documentId);
  }

  async function createSnapshot(userId, documentId, { label = null } = {}) {
    const document = await getAccessibleDocument(userId, documentId);
    if (!canEditDocument(document.permission)) {
      throw HttpError.forbidden('You do not have permission to create snapshots.');
    }
    return db.snapshots.create({
      id: newId(),
      documentId,
      createdBy: userId,
      title: document.title,
      content: document.content ?? '',
      label,
    });
  }

  async function restoreSnapshot(userId, documentId, snapshotId) {
    const document = await getAccessibleDocument(userId, documentId);
    if (!canEditDocument(document.permission)) {
      throw HttpError.forbidden('You do not have permission to restore snapshots.');
    }
    const snapshot = await db.snapshots.findById(snapshotId);
    if (!snapshot || snapshot.documentId !== documentId) {
      throw HttpError.notFound('Snapshot not found for this document.');
    }
    return updateDocument(userId, documentId, {
      title: snapshot.title,
      content: snapshot.content,
    });
  }

  async function deleteDocument(userId, documentId) {
    const document = await getAccessibleDocument(userId, documentId);
    if (!canDeleteDocument(document.permission)) {
      throw HttpError.forbidden('Only the owner can delete this document.');
    }
    await db.documents.delete(documentId);
  }

  async function getMetrics(userId, documentId, { limit = 100 } = {}) {
    await getAccessibleDocument(userId, documentId);
    const metrics = db.metrics?.listForDocument
      ? await db.metrics.listForDocument(documentId, { limit })
      : [];
    const total = metrics.length;
    const successes = metrics.filter((m) => m.success).length;
    const convergedEvents = metrics.filter((m) => m.converged !== false).length;
    const ratios = metrics.filter((m) => m.fullBytes > 0).map((m) => m.payloadBytes / m.fullBytes);
    const meanPayloadRatio =
      ratios.length > 0 ? ratios.reduce((sum, r) => sum + r, 0) / ratios.length : 0;

    return {
      metrics,
      summary: {
        totalEvents: total,
        successRate: total > 0 ? successes / total : 1,
        convergenceRate: total > 0 ? convergedEvents / total : 1,
        meanPayloadRatio: Number(meanPayloadRatio.toFixed(4)),
      },
    };
  }

  return {
    listDocuments,
    createDocument,
    getDocument,
    updateDocument,
    deleteDocument,
    listMembers,
    addMember,
    updateMemberPermission,
    removeMember,
    listSnapshots,
    createSnapshot,
    restoreSnapshot,
    getMetrics,
  };
}
