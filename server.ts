import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { initSchema } from './server/db.ts';
import { attachRequestRef } from './server/security.ts';
import { authRouter } from './server/routes/auth.ts';
import { clientsAndUsersRouter } from './server/routes/clientsAndUsers.ts';
import { casesRouter, ownershipRouter } from './server/routes/cases.ts';
import { importsRouter } from './server/routes/imports.ts';
import { allocationsRouter } from './server/routes/allocations.ts';
import { releasesRouter } from './server/routes/releases.ts';
import { transfersRouter } from './server/routes/transfers.ts';
import { paymentsRouter } from './server/routes/payments.ts';
import { rollbackRouter } from './server/routes/rollback.ts';
import { dashboardRouter, reportsRouter } from './server/routes/reportsAndDashboard.ts';

initSchema();

const app = express();
app.set('trust proxy', 1);

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors *;"
  );
  next();
});

app.use(express.json({ limit: '10mb' }));
app.use(attachRequestRef);

app.get('/api/v1/health', (_req, res) => {
  res.json({ status: 'ok', timezone: 'UTC' });
});

app.use('/api/v1/auth', authRouter);
app.use('/api/v1', clientsAndUsersRouter);
app.use('/api/v1/cases', casesRouter);
app.use('/api/v1/ownership', ownershipRouter);
app.use('/api/v1/imports', importsRouter);
app.use('/api/v1/allocations', allocationsRouter);
app.use(
  '/api/v1/allocation-strategies',
  (req, _res, next) => {
    req.url = `/strategies${req.url === '/' ? '' : req.url}`;
    next();
  },
  allocationsRouter
);
app.use('/api/v1/releases', releasesRouter);
app.use('/api/v1/transfers', transfersRouter);
app.use('/api/v1/payments', paymentsRouter);
app.use(
  '/api/v1/settlements',
  (req, _res, next) => {
    req.url = `/settlements${req.url === '/' ? '' : req.url}`;
    next();
  },
  paymentsRouter
);
app.use('/api/v1/rollback', rollbackRouter);
app.use('/api/v1/dashboard', dashboardRouter);
app.use('/api/v1/reports', reportsRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (!req.path.startsWith('/api')) {
    next(err);
    return;
  }
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'Uploaded file exceeds maximum allowed size limit.' });
      return;
    }
    res.status(400).json({ error: `File upload error: ${err.message}` });
    return;
  }
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Malformed JSON request payload.' });
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal server error.';
  res.status(500).json({ error: message });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Mahavtaar Intelligent Case Manager listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
