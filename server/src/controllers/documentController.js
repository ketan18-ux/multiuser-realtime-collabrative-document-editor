export function createDocumentController({ documentService }) {
  return {
    async list(req, res) {
      const documents = await documentService.listDocuments(req.user.id, req.validated.query);
      res.json({ documents });
    },

    async create(req, res) {
      const document = await documentService.createDocument(req.user.id, req.validated.body);
      res.status(201).location(`/api/documents/${document.id}`).json({ document });
    },

    async get(req, res) {
      const document = await documentService.getDocument(req.user.id, req.params.id);
      res.json({ document });
    },

    async update(req, res) {
      const document = await documentService.updateDocument(
        req.user.id,
        req.params.id,
        req.validated.body,
      );
      res.json({ document });
      if (req.app?.locals?.wsCollab?.broadcastDocumentUpdate) {
        req.app.locals.wsCollab.broadcastDocumentUpdate(req.params.id, document).catch(() => {});
      }
    },

    async remove(req, res) {
      await documentService.deleteDocument(req.user.id, req.params.id);
      res.status(204).end();
    },

    async listMembers(req, res) {
      const members = await documentService.listMembers(req.user.id, req.params.id);
      res.json({ members });
    },

    async addMember(req, res) {
      const members = await documentService.addMember(req.user.id, req.params.id, req.body || {});
      res.status(201).json({ members });
    },

    async updateMember(req, res) {
      const members = await documentService.updateMemberPermission(
        req.user.id,
        req.params.id,
        req.params.userId,
        req.validated.body,
      );
      res.json({ members });
    },

    async removeMember(req, res) {
      const members = await documentService.removeMember(
        req.user.id,
        req.params.id,
        req.params.userId,
      );
      res.json({ members });
    },

    async listSnapshots(req, res) {
      const snapshots = await documentService.listSnapshots(req.user.id, req.params.id);
      res.json({ snapshots });
    },

    async createSnapshot(req, res) {
      const snapshot = await documentService.createSnapshot(
        req.user.id,
        req.params.id,
        req.validated.body,
      );
      res.status(201).json({ snapshot });
    },

    async restoreSnapshot(req, res) {
      const document = await documentService.restoreSnapshot(
        req.user.id,
        req.params.id,
        req.params.snapshotId,
      );
      res.json({ document });
      if (req.app?.locals?.wsCollab?.broadcastDocumentUpdate) {
        req.app.locals.wsCollab.broadcastDocumentUpdate(req.params.id, document).catch(() => {});
      }
    },

    async getMetrics(req, res) {
      const result = await documentService.getMetrics(req.user.id, req.params.id);
      res.json(result);
    },
  };
}
