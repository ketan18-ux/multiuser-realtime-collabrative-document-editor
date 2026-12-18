import { Router } from 'express';
import { validateRequest } from '../middleware/validateRequest.js';
import {
  documentCreateSchema,
  documentReplaceSchema,
  documentPatchSchema,
  documentListQuerySchema,
} from '../validators/schemas.js';

/** All document routes require authentication; access checks live in documentService. */
export function createDocumentRoutes({ documentController, authenticate }) {
  const router = Router();
  router.use(authenticate);

  router.get('/', validateRequest({ query: documentListQuerySchema }), documentController.list);
  router.post('/', validateRequest({ body: documentCreateSchema }), documentController.create);
  router.get('/:id', documentController.get);
  router.get('/:id/members', documentController.listMembers);
  router.post('/:id/members', documentController.addMember);
  router.get('/:id/metrics', documentController.getMetrics);
  router.put('/:id', validateRequest({ body: documentReplaceSchema }), documentController.update);
  router.patch('/:id', validateRequest({ body: documentPatchSchema }), documentController.update);
  router.delete('/:id', documentController.remove);

  return router;
}
