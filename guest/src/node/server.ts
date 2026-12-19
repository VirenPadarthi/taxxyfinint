// Local server: `node src/node/server.ts` (Node 22.18+). Serves web/ and the API
// with the same core code the Worker runs. For development and tests only.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, extname, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { handleApi, getConfig } from "../core/app.ts";
import { runJob } from "../core/jobs.ts";
import { sweep } from "../core/cleanup.ts";
import { builtinSamples } from "../core/samples.ts";
import { withSecurityHeaders } from "../core/util.ts";
import type { Deps } from "../core/types.ts";
import { SqliteDb, FsBlobStore, LocalQueue, consoleLogger } from "./adapters.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

export interface LocalApp {
  deps: Deps;
  db: SqliteDb;
  store: FsBlobStore;
  queue: LocalQueue;
  close(): void;
}

export function createLocalApp(opts: { dataDir: string; env: Record<string, string | undefined>; now?: () => number; providers?: Deps["providers"] }): LocalApp {
  mkdirSync(opts.dataDir, { recursive: true });
  const db = new SqliteDb(join(opts.dataDir, "taxxy.sqlite"));
  db.migrate(join(root, "migrations"));
  const store = new FsBlobStore(join(opts.dataDir, "objects"));
  const queue = new LocalQueue();
  const pending = new Set<Promise<unknown>>();
  const deps: Deps = {
    db,
    store,
    queue,
    env: opts.env,
    now: opts.now ?? Date.now,
    defer: (p) => {
      pending.add(p);
      p.finally(() => pending.delete(p));
    },
    fetch: globalThis.fetch,
    samples: builtinSamples(),
    log: consoleLogger(),
    ...(opts.providers ? { providers: opts.providers } : {}),
  };
  queue.setHandler(async (jobId) => runJob(deps, await getConfig(deps), jobId));
  return { deps, db, store, queue, close: () => db.close() };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

function staticResponse(pathname: string): Response {
  const webRoot = join(root, "web");
  let rel = pathname === "/" ? "/index.html" : pathname;
  if (!extname(rel)) rel += ".html"; // /privacy -> privacy.html
  const file = normalize(join(webRoot, rel));
  if (!file.startsWith(webRoot) || !existsSync(file) || file.endsWith("_headers")) {
    return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
  }
  return new Response(readFileSync(file), { headers: { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" } });
}

export function startServer(app: LocalApp, port: number) {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = `http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    headers.set("x-taxxy-client-ip", req.socket.remoteAddress ?? "unknown"); // never trusted from the client
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = new Request(url, {
      method: req.method,
      headers,
      body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined,
      // @ts-expect-error Node requires duplex for streamed bodies
      duplex: "half",
    });
    const pathname = new URL(url).pathname;
    const response = pathname.startsWith("/api/") ? await handleApi(request, app.deps) : withSecurityHeaders(staticResponse(pathname));
    res.statusCode = response.status;
    response.headers.forEach((v, k) => res.setHeader(k, v));
    if (!response.body) return res.end();
    const reader = response.body.getReader();
    req.on("close", () => reader.cancel().catch(() => {}));
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
  });
  server.listen(port);
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = { ...process.env } as Record<string, string | undefined>;
  const dataDir = env.TAXXY_DATA_DIR ?? join(root, ".local-data");
  const app = createLocalApp({ dataDir, env });
  const port = Number(env.PORT ?? 8787);
  startServer(app, port);
  const interval = Number(env.SWEEP_INTERVAL_SECONDS ?? 60) * 1000;
  setInterval(async () => {
    try {
      await sweep(app.deps, await getConfig(app.deps));
    } catch {
      app.deps.log.event("sweep_failed");
    }
  }, interval);
  // Recover work left by a previous process (restart test).
  getConfig(app.deps).then((cfg) => sweep(app.deps, cfg));
  console.log(JSON.stringify({ evt: "listening", port, sweepEverySeconds: interval / 1000 }));
}
