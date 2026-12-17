import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from './server/db.ts';
import { runMigrations } from './server/migrations.ts';
import { createAccountRouter } from './server/routes/account.ts';
import { createDashboardRouter } from './server/routes/dashboard.ts';
import { createV1Router } from './server/routes/v1.ts';
import { createAdminRouter } from './server/routes/admin.ts';
import { createPublicRouter } from './server/routes/public.ts';
import { createPaymentWebhookHandler } from './server/routes/upiWebhook.ts';
import { syncExpiredTrialAndAutoPay } from './server/billingTrial.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function createApp(customDbUrl?: string) {
  const db = getDb(customDbUrl);
  await runMigrations(db);

  const app = express();
  app.set('trust proxy', 1);

  // Security headers compatible with AI Studio preview iframe & Firebase Google OAuth popups
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      frameguard: false,
    })
  );

  // CORS restrictions
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (
          origin.includes('localhost') ||
          origin.includes('127.0.0.1') ||
          origin.endsWith('.run.app') ||
          origin === 'https://auth.s-d.us.ci'
        ) {
          return callback(null, true);
        }
        if (process.env.APP_URL && origin === process.env.APP_URL) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Sandeep-Key',
        'X-User-Token',
        'Idempotency-Key',
        'X-Payment-Signature',
      ],
    })
  );

  // Generic signed UPI payment webhook intake must receive raw UTF-8 Buffer before express.json()
  app.post('/api/webhooks/payments', express.raw({ type: 'application/json' }), createPaymentWebhookHandler(db));

  // Request size limit (15 MB to permit up to 10 MB base64 file uploads)
  app.use(express.json({ limit: '15mb' }));

  // Mount API routes
  app.use('/api', createPublicRouter(db));
  app.use('/api/account', createAccountRouter(db));
  app.use('/api/dashboard', createDashboardRouter(db));
  app.use('/api/admin', createAdminRouter(db));
  app.use('/v1', createV1Router(db));

  // Centralized API error handler (never leaks stack traces or secrets)
  app.use((err: Error, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    console.error('Unhandled server error:', err.message);
    return res.status(500).json({
      error: 'internal_server_error',
      message: 'An unexpected server error occurred.',
    });
  });

  return { app, db };
}

async function startServer() {
  const { app, db } = await createApp();
  const PORT = Number(process.env.PORT || 3000);

  // Periodically check for expired 3-day free trials and trigger UPI AutoPay renewals
  syncExpiredTrialAndAutoPay(db).catch(() => {});
  setInterval(() => {
    syncExpiredTrialAndAutoPay(db).catch(() => {});
  }, 5 * 60 * 1000);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Sandeep Auth server listening on http://0.0.0.0:${PORT}`);
  });
}

// Start HTTP listener when executed directly (not when imported in tests)
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start Sandeep Auth server:', err);
    process.exit(1);
  });
}
