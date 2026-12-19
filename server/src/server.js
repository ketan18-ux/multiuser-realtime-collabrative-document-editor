import http from 'node:http';
import { loadConfig } from './config/env.js';
import { createDatabase } from './database/database.js';
import { createApp } from './app.js';
import { createCollaborationWsServer } from './engines/e4/wsServer.js';

const SESSION_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

async function main() {
  const config = loadConfig();
  const db = createDatabase(config.database);
  if (config.database.client === 'sqlite') {
    await db.migrate();
  }
  const app = createApp({ config, db });

  const server = http.createServer(app);
  const wsCollab = createCollaborationWsServer({
    httpServer: server,
    app,
    serverId: config.database.client === 'postgres' ? 'cloud' : 'local',
  });

  let listenRetries = 0;
  server.on('error', (err) => {
    if (err?.code === 'EADDRINUSE' && listenRetries < 6) {
      listenRetries += 1;
      console.warn(`[server] Port ${config.port} busy, retrying in 400ms (${listenRetries}/6)...`);
      setTimeout(() => {
        server.close();
        server.listen(config.port, config.host);
      }, 400);
      return;
    }
    console.error('[server] HTTP server error:', err.message);
  });

  server.listen(config.port, config.host, () => {
    const target = config.database.client === 'sqlite' ? config.database.sqlitePath : 'PostgreSQL';
    console.log(`[server] API listening on http://localhost:${config.port} (${config.env})`);
    console.log(`[server] WebSocket endpoint ready on ws://localhost:${config.port}/ws`);
    console.log(`[server] Database: ${config.database.client} -> ${target}`);
    if (config.serveClient) console.log(`[server] Serving client from ${config.clientDistPath}`);

    if (config.database.client !== 'sqlite') {
      db.migrate().catch((err) => {
        console.warn('[server] Background database migration check failed:', err.message);
      });
    }
  });

  const cleanup = setInterval(() => {
    db.sessions
      .deleteExpired()
      .catch((error) => console.error('[server] Session cleanup failed:', error));
  }, SESSION_CLEANUP_INTERVAL_MS);
  cleanup.unref();

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received, shutting down...`);
    clearInterval(cleanup);
    await wsCollab.close().catch(() => {});
    server.closeAllConnections?.();
    server.close(async () => {
      await db.close().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1500).unref();
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[server] Unhandled promise rejection:', reason);
});

main().catch((error) => {
  console.error('[server] Failed to start:', error.message);
  process.exit(1);
});
