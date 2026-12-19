// Cloudflare Worker entry: static assets + API (fetch), cleanup/recovery sweeper
// (scheduled, every minute), and extraction job consumer (queue).

import { handleApi, getConfig } from "./core/app.ts";
import { runJob } from "./core/jobs.ts";
import { sweep } from "./core/cleanup.ts";
import { builtinSamples } from "./core/samples.ts";
import type { BlobStore, Db, Deps } from "./core/types.ts";

interface Env {
  DB: Db;
  DOCS: BlobStore;
  JOBS: { send(body: unknown): Promise<void> };
  ASSETS: { fetch(req: Request): Promise<Response> };
  [key: string]: unknown;
}
interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}
interface QueueMessage {
  body: { jobId?: string };
  ack(): void;
  retry(): void;
}

const samples = builtinSamples();

function deps(env: Env, ctx: Ctx): Deps {
  const strings: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) if (typeof v === "string") strings[k] = v;
  return {
    db: env.DB,
    store: env.DOCS,
    queue: { send: (m) => env.JOBS.send(m) },
    env: strings,
    now: Date.now,
    defer: (p) => ctx.waitUntil(p),
    fetch: (input, init) => fetch(input, init),
    samples,
    log: {
      // Event names and scalar counters only. Never document text, prompts, tokens or IPs.
      event: (name, meta) => console.log(JSON.stringify({ evt: name, ...(meta ?? {}) })),
    },
  };
}

export default {
  async fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) return handleApi(req, deps(env, ctx));
    return env.ASSETS.fetch(req); // security headers come from web/_headers
  },

  async scheduled(_controller: unknown, env: Env, ctx: Ctx): Promise<void> {
    const d = deps(env, ctx);
    await sweep(d, await getConfig(d));
  },

  async queue(batch: { messages: QueueMessage[] }, env: Env, ctx: Ctx): Promise<void> {
    const d = deps(env, ctx);
    const cfg = await getConfig(d);
    for (const msg of batch.messages) {
      try {
        if (msg.body?.jobId) await runJob(d, cfg, msg.body.jobId);
        msg.ack();
      } catch {
        // runJob records its own failures; an exception here is infrastructure (D1/R2). Let the queue retry.
        msg.retry();
      }
    }
  },
};
