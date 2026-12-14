import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

import { createAuthService } from './services/authService.js';
import { createDocumentService } from './services/documentService.js';
import { createUserService } from './services/userService.js';
import { createAuthController } from './controllers/authController.js';
import { createDocumentController } from './controllers/documentController.js';
import { createUserController } from './controllers/userController.js';
import { createAuthRoutes } from './routes/authRoutes.js';
import { createDocumentRoutes } from './routes/documentRoutes.js';
import { createUserRoutes } from './routes/userRoutes.js';
import { createAuthenticate } from './middleware/authenticate.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

/**
 * Builds the Express application. Dependencies (config, database adapter) are
 * injected so tests can run the real app against an in-memory database.
 *
 * Returns the app with `app.locals.services` exposing the service layer, which
 * future transports (e.g. a WebSocket server) can reuse for authentication.
 */
export function createApp({ config, db }) {
  const app = express();

  const services = {
    auth: createAuthService({ db, config }),
    documents: createDocumentService({ db }),
    users: createUserService({ db }),
  };
  app.locals.services = services;
  app.locals.db = db;

  const authenticate = createAuthenticate({ authService: services.auth, config });

  app.disable('x-powered-by');
  if (config.trustProxy && config.trustProxy !== 'false') {
    const numeric = Number(config.trustProxy);
    app.set('trust proxy', Number.isNaN(numeric) ? config.trustProxy : numeric);
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          // CodeMirror injects its theme styles at runtime.
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          workerSrc: ["'self'"],
          manifestSrc: ["'self'"],
          upgradeInsecureRequests: config.isProduction && config.auth.cookieSecure ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.use(
    '/api',
    cors((req, callback) => {
      const origin = req.get('origin');
      const sameOrigin = origin === `${req.protocol}://${req.get('host')}`;
      // Same-origin and non-browser requests (no Origin header) are always allowed;
      // cross-origin browser requests must come from an allow-listed client origin.
      if (origin && !sameOrigin && !config.clientOrigins.includes(origin)) {
        return callback(new Error('Not allowed by CORS'));
      }
      return callback(null, {
        origin: Boolean(origin),
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
        allowedHeaders: ['Content-Type'],
        maxAge: 600,
      });
    }),
  );

  app.use(express.json({ limit: config.jsonBodyLimit }));
  app.use(cookieParser());

  // API responses contain private data and must never be cached.
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  let lastDbHealthOkAt = 0;
  app.get('/api/health', async (_req, res) => {
    const now = Date.now();
    if (now - lastDbHealthOkAt > 15000) {
      await db.healthCheck();
      lastDbHealthOkAt = now;
    }
    res.json({ status: 'ok', database: db.dialect, time: new Date().toISOString() });
  });

  // Lightweight E1 RTT probe endpoint
  app.get('/api/ping', (_req, res) => {
    res.json({ status: 'ok', time: Date.now() });
  });

  // Lightweight E1 downlink throughput probe endpoint (default 20 KB, max 64 KB)
  app.get('/api/blob', (req, res) => {
    const requested = Number.parseInt(req.query.size, 10);
    const size = Number.isInteger(requested) ? Math.min(65536, Math.max(1024, requested)) : 20480;
    res.set('Content-Type', 'application/octet-stream');
    res.set('Content-Length', String(size));
    res.send(Buffer.alloc(size, 0x61));
  });

  app.use(
    '/api/auth',
    createAuthRoutes({
      authController: createAuthController({ authService: services.auth, config }),
      authenticate,
      config,
    }),
  );
  app.use(
    '/api/users',
    createUserRoutes({ userController: createUserController({ userService: services.users }), authenticate }),
  );
  app.use(
    '/api/documents',
    createDocumentRoutes({
      documentController: createDocumentController({ documentService: services.documents }),
      authenticate,
    }),
  );
  app.use('/api', notFoundHandler);

  // Production: serve the built single-page application from the same origin.
  if (config.serveClient) {
    const indexHtml = path.join(config.clientDistPath, 'index.html');
    if (fs.existsSync(indexHtml)) {
      app.use(express.static(config.clientDistPath, { index: false, maxAge: '1h' }));
      app.get(/^\/(?!api\/).*/, (_req, res) => {
        res.set('Cache-Control', 'no-cache');
        res.sendFile(indexHtml);
      });
    } else {
      console.warn(`[app] SERVE_CLIENT is enabled but ${indexHtml} was not found. Run "npm run build".`);
    }
  }

  app.use(errorHandler);
  return app;
}
