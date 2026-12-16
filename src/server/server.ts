import 'dotenv/config';
import { setupLogInterception } from './logInterceptor.js';
setupLogInterception();

import { setGlobalDispatcher, Agent } from 'undici';

// Configure undici dispatcher for Node.js global fetch to prevent HeadersTimeoutError during long LLM streams
try {
  setGlobalDispatcher(new Agent({
    headersTimeout: 300000,
    bodyTimeout: 300000,
    connectTimeout: 60000,
    keepAliveTimeout: 10000,
    keepAliveMaxTimeout: 60000,
  }));
} catch (_) {}

import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { apiRouter } from './api.js';

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.get('/api/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use('/api', apiRouter);

  // Vite integration in development mode
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use((req, res, next) => {
      if (/^\/(?:server\.cjs(?:\.map)?|server-build(?:\/.*)?|\.env.*)$/i.test(req.path)) {
        return res.status(404).end();
      }
      return next();
    });
    app.use(express.static(distPath, { dotfiles: 'deny' }));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
