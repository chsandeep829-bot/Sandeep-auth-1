// Cloudflare Workers adapter for the existing Express application.
// API routes stay on Express; Vite's built SPA is served by the ASSETS binding.
import { createApp } from './server.ts';
import { syncExpiredTrialAndAutoPay } from './server/billingTrial.ts';
// @ts-expect-error Cloudflare Workers runtime built-in module.
import { httpServerHandler } from 'cloudflare:node';

type WorkerEnv = {
  ASSETS: { fetch(request: Request): Promise<Response> };
};
type WorkerContext = { waitUntil(promise: Promise<unknown>): void };

const { app, db } = await createApp();

// Cloudflare's Node HTTP bridge adapts this Express listener to Worker requests.
app.listen(3000);
const expressHandler = httpServerHandler({ port: 3000 });

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    const isApiRequest =
      pathname === '/api' ||
      pathname.startsWith('/api/') ||
      pathname === '/v1' ||
      pathname.startsWith('/v1/');

    // Serve built frontend routes and public assets through Cloudflare Static Assets.
    if (!isApiRequest && (request.method === 'GET' || request.method === 'HEAD')) {
      return env.ASSETS.fetch(request);
    }

    return expressHandler(request, env, ctx);
  },

  scheduled(_controller: unknown, _env: WorkerEnv, ctx: WorkerContext): void {
    // Preserve the existing five-minute trial expiry / AutoPay maintenance task.
    ctx.waitUntil(syncExpiredTrialAndAutoPay(db));
  },
};
