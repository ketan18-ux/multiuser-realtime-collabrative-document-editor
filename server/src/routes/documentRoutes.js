import { Router } from 'express';
import { validateRequest } from '../middleware/validateRequest.js';
import {
  documentCreateSchema,
  documentReplaceSchema,
  documentPatchSchema,
  documentListQuerySchema,
  memberUpdateSchema,
  snapshotCreateSchema,
} from '../validators/schemas.js';

export function createDocumentRoutes({ documentController, authenticate }) {
  const router = Router();
  router.use(authenticate);

  router.get('/', validateRequest({ query: documentListQuerySchema }), documentController.list);
  router.post('/', validateRequest({ body: documentCreateSchema }), documentController.create);
  router.get('/:id', documentController.get);
  router.get('/:id/members', documentController.listMembers);
  router.post('/:id/members', documentController.addMember);
  router.patch(
    '/:id/members/:userId',
    validateRequest({ body: memberUpdateSchema }),
    documentController.updateMember,
  );
  router.delete('/:id/members/:userId', documentController.removeMember);
  router.get('/:id/snapshots', documentController.listSnapshots);
  router.post(
    '/:id/snapshots',
    validateRequest({ body: snapshotCreateSchema }),
    documentController.createSnapshot,
  );
  router.post('/:id/snapshots/:snapshotId/restore', documentController.restoreSnapshot);
  router.get('/:id/metrics', documentController.getMetrics);
  router.put('/:id', validateRequest({ body: documentReplaceSchema }), documentController.update);
  router.patch('/:id', validateRequest({ body: documentPatchSchema }), documentController.update);
  router.delete('/:id', documentController.remove);

  return router;
}
