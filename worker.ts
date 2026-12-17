import { httpServerHandler } from "cloudflare:node";
import { createApp } from "./server.ts";
import { getDb } from "./server/db.ts";
import { syncExpiredTrialAndAutoPay } from "./server/billingTrial.ts";

// Cloudflare's Node HTTP bridge allows the existing Express API to run
// without changing its authentication, database, or payment route logic.
const { app } = await createApp();

app.get("/healthz", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "Sandeep Auth",
    timestamp: new Date().toISOString(),
  });
});

// Static frontend files are served by Cloudflare Workers Static Assets.
// Only API paths are configured to execute this Express Worker.
app.listen(3000);

const httpHandler = httpServerHandler({ port: 3000 });

export default {
  ...httpHandler,
  scheduled(_controller: unknown, _env: unknown, ctx: { waitUntil(promise: Promise<unknown>): void }) {
    ctx.waitUntil(syncExpiredTrialAndAutoPay(getDb()));
  },
};
