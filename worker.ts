import { httpServerHandler } from "cloudflare:node";
import express from "express";
import { createApp } from "./server.ts";
import { syncExpiredTrialAndAutoPay } from "./server/billingTrial.ts";

// Do not open database connections or run migrations at module initialization.
// Cloudflare only permits network I/O inside an event handler.
const bridgeApp = express();
let appPromise: ReturnType<typeof createApp> | undefined;

bridgeApp.use((req, res, next) => {
  appPromise ??= createApp().catch((err) => {
    appPromise = undefined;
    throw err;
  });
  void appPromise
    .then(({ app }) => app(req, res, next))
    .catch(next);
});

bridgeApp.use((err: Error, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  console.error('Worker bridge error:', err?.message || err);
  return res.status(500).json({
    error: 'internal_server_error',
    message: err?.message || 'An unexpected server error occurred.',
  });
});

// The Node HTTP bridge is initialized globally; actual DB work is lazy per event.
bridgeApp.listen(3000);
const httpHandler = httpServerHandler({ port: 3000 });

export default {
  fetch: httpHandler.fetch,
  scheduled(_controller: unknown, _env: unknown, ctx: { waitUntil(promise: Promise<unknown>): void }) {
    ctx.waitUntil(
      (async () => {
        const { db } = await (appPromise ??= createApp());
        await syncExpiredTrialAndAutoPay(db);
      })()
    );
  },
};
