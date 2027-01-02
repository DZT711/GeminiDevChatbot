/**
 * Test-only child-process worker for PREF-01A.5.1 real multi-process PostgreSQL qualification.
 * Mounts the real production UserController on an ephemeral localhost port with its own
 * independent process-local `userStateRevisions` Map. NEVER imported by production code.
 */
import http from 'node:http';
import express from 'express';
import { mountUserController } from '../../controllers/UserController.js';
import { pool as appPool } from '../../db/index.js';

async function main() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  mountUserController(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;

  process.stdout.write(`${JSON.stringify({ ready: true, port, pid: process.pid })}\n`);

  const shutdown = async () => {
    try {
      server.close();
    } catch {
      // ignore
    }
    try {
      await appPool.end();
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.on('SIGTERM', () => { void shutdown(); });
  process.on('SIGINT', () => { void shutdown(); });
  process.stdin.on('end', () => { void shutdown(); });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
