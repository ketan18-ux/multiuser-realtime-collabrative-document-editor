/** HTTP layer for documents. Access control is enforced in services/documentService.js. */
export function createDocumentController({ documentService }) {
  return {
    /** GET /api/documents?search=&limit= */
    async list(req, res) {
      const documents = await documentService.listDocuments(req.user.id, req.validated.query);
      res.json({ documents });
    },

    /** POST /api/documents */
    async create(req, res) {
      const document = await documentService.createDocument(req.user.id, req.validated.body);
      res.status(201).location(`/api/documents/${document.id}`).json({ document });
    },

    /** GET /api/documents/:id */
    async get(req, res) {
      const document = await documentService.getDocument(req.user.id, req.params.id);
      res.json({ document });
    },

    /** PUT /api/documents/:id (title + content) and PATCH /api/documents/:id (any subset). */
    async update(req, res) {
      const document = await documentService.updateDocument(req.user.id, req.params.id, req.validated.body);
      res.json({ document });
      if (req.app?.locals?.wsCollab?.broadcastDocumentUpdate) {
        req.app.locals.wsCollab.broadcastDocumentUpdate(req.params.id, document).catch(() => {});
      }
    },

    /** DELETE /api/documents/:id */
    async remove(req, res) {
      await documentService.deleteDocument(req.user.id, req.params.id);
      res.status(204).end();
    },

    /** GET /api/documents/:id/members */
    async listMembers(req, res) {
      const members = await documentService.listMembers(req.user.id, req.params.id);
      res.json({ members });
    },

    /** POST /api/documents/:id/members */
    async addMember(req, res) {
      const members = await documentService.addMember(req.user.id, req.params.id, req.body || {});
      res.status(201).json({ members });
    },

    /** GET /api/documents/:id/metrics */
    async getMetrics(req, res) {
      const result = await documentService.getMetrics(req.user.id, req.params.id);
      res.json(result);
    },
  };
}
