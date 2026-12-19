import { Router } from 'express';
import { validateRequest } from '../middleware/validateRequest.js';
import { createLoginRateLimiter, createRegisterRateLimiter } from '../middleware/rateLimiter.js';
import { registerSchema, loginSchema } from '../validators/schemas.js';

export function createAuthRoutes({ authController, authenticate, config }) {
  const router = Router();

  router.post(
    '/register',
    createRegisterRateLimiter(config.rateLimit),
    validateRequest({ body: registerSchema }),
    authController.register,
  );
  router.post(
    '/login',
    createLoginRateLimiter(config.rateLimit),
    validateRequest({ body: loginSchema }),
    authController.login,
  );
  router.post('/logout', authController.logout);
  router.get('/me', authenticate, authController.me);

  return router;
}
