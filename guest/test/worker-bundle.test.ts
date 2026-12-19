// Contract test for the production Worker bundle (dist/worker.js, built by `npm run build:worker`).
// Drives the bundle's fetch / scheduled / queue handlers with D1-, R2-, Queue- and Assets-shaped
// bindings backed by SQLite and the filesystem. This checks the bundle and the binding contract;
// it is NOT a substitute for running on workerd (`wrangler dev`) or on Cloudflare.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { here } from "./helpers.ts";
import { SqliteDb, FsBlobStore } from "../src/node/adapters.ts";

const bundle = join(here, "..", "dist", "worker.js");

test("production bundle: fetch → queue consumer → scheduled sweeper, with Cloudflare-shaped bindings", { skip: !existsSync(bundle) && "run npm run build:worker first" }, async () => {
  const worker = (await import(bundle)).default as {
    fetch(r: Request, env: unknown, ctx: unknown): Promise<Response>;
    scheduled(c: unknown, env: unknown, ctx: unknown): Promise<void>;
    queue(b: unknown, env: unknown, ctx: unknown): Promise<void>;
  };
  const dir = mkdtempSync(join(tmpdir(), "taxxy-bundle-"));
  const db = new SqliteDb(join(dir, "d1.sqlite"));
  db.migrate(join(here, "..", "migrations"));
  const sent: { jobId: string }[] = [];
  const env = {
    DB: db,
    DOCS: new FsBlobStore(join(dir, "r2")),
    JOBS: { send: async (m: { jobId: string }) => void sent.push(m) },
    ASSETS: { fetch: async () => new Response("<!doctype html>asset", { headers: { "content-type": "text/html" } }) },
    RATE_LIMIT_SECRET: "bundle-test",
    IDLE_TIMEOUT_SECONDS: "900",
  };
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://taxxy.example${path}`, init), env, ctx);

  assert.equal(await (await call("/")).text(), "<!doctype html>asset", "non-API paths go to static assets");
  const created = await call("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "demo", acceptedDisclosure: true }) });
  assert.equal(created.status, 201);
  assert.ok(created.headers.get("content-security-policy"));
  const { token } = (await created.json()) as { token: string };
  const auth = { authorization: `Bearer ${token}` };
  const add = await call("/api/documents/sample", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ sampleId: "invoice-pdf" }) });
  assert.equal(add.status, 202);
  assert.equal(sent.length, 1, "job enqueued on the Queue binding");

  let acked = 0;
  await worker.queue({ messages: [{ body: sent[0], ack: () => acked++, retry: () => assert.fail("retry") }] }, env, ctx);
  assert.equal(acked, 1);
  const docs = (await (await call("/api/documents", { headers: auth })).json()) as { documents: { status: string; result_source: string }[] };
  assert.deepEqual(docs.documents.map((d) => [d.status, d.result_source]), [["ready", "precomputed"]]);

  await call("/api/session/end", { method: "POST", headers: auth });
  await Promise.all(waits);
  await worker.scheduled({ cron: "* * * * *" }, env, ctx);
  assert.equal((await call("/api/documents", { headers: auth })).status, 401);
  assert.equal((env.DOCS as FsBlobStore).allKeys().length, 0);
});
