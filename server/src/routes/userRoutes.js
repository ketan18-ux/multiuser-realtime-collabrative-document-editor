import { Router } from 'express';
import { validateRequest } from '../middleware/validateRequest.js';
import { profileUpdateSchema } from '../validators/schemas.js';

export function createUserRoutes({ userController, authenticate }) {
  const router = Router();
  router.use(authenticate);

  router.get('/me', userController.getMe);
  router.put('/me', validateRequest({ body: profileUpdateSchema }), userController.updateMe);

  return router;
}
