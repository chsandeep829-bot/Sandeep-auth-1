import { httpServerHandler } from "cloudflare:node";
import express from "express";
import { createApp } from "./server.ts";
import { syncExpiredTrialAndAutoPay } from "./server/billingTrial.ts";

// Do not open database connections or run migrations at module initialization.
// Cloudflare only permits network I/O inside an event handler.
const bridgeApp = express();
let appPromise: ReturnType<typeof createApp> | undefined;

bridgeApp.use((req, res, next) => {
  appPromise ??= createApp();
  void appPromise
    .then(({ app }) => app(req, res, next))
    .catch(next);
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
