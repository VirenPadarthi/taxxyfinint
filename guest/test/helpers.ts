import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalApp, type LocalApp } from "../src/node/server.ts";
import { handleApi, getConfig } from "../src/core/app.ts";
import { sweep } from "../src/core/cleanup.ts";
import type { Deps } from "../src/core/types.ts";

export const here = dirname(fileURLToPath(import.meta.url));
export const fixture = (name: string) => new Uint8Array(readFileSync(join(here, "fixtures", name)));
export const sample = (name: string) => new Uint8Array(readFileSync(join(here, "..", "samples", name)));

export interface TestApp extends LocalApp {
  clock: { t: number };
  dataDir: string;
  call(method: string, path: string, opts?: { token?: string; json?: unknown; bytes?: Uint8Array; headers?: Record<string, string> }): Promise<Response>;
  newSession(mode?: "demo" | "real", headers?: Record<string, string>): Promise<string>;
  sweep(): ReturnType<typeof sweep>;
  settle(): Promise<void>;
}

export function makeApp(env: Record<string, string> = {}, opts: { providers?: Deps["providers"]; dataDir?: string; clock?: { t: number } } = {}): TestApp {
  process.env.TAXXY_LOG = "0";
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), "taxxy-test-"));
  const clock = opts.clock ?? { t: Date.UTC(2026, 11, 19, 15, 0, 0) };
  const app = createLocalApp({
    dataDir,
    env: { RATE_LIMIT_SECRET: "test-secret", TOUCH_THROTTLE_SECONDS: "0", ...env },
    now: () => clock.t,
    providers: opts.providers,
  });
  let ip = 0;
  const t: TestApp = {
    ...app,
    clock,
    dataDir,
    async call(method, path, o = {}) {
      const headers: Record<string, string> = { ...(o.headers ?? {}) };
      if (o.token) headers.authorization = `Bearer ${o.token}`;
      let body: BodyInit | undefined;
      if (o.json !== undefined) {
        headers["content-type"] = "application/json";
        body = JSON.stringify(o.json);
      } else if (o.bytes) {
        headers["content-type"] ??= "application/octet-stream";
        body = o.bytes as Uint8Array<ArrayBuffer>;
      }
      if (!headers["x-taxxy-client-ip"]) headers["x-taxxy-client-ip"] = `10.0.0.${(ip++ % 250) + 1}`;
      return handleApi(new Request(`http://taxxy.test${path}`, { method, headers, body }), app.deps);
    },
    async newSession(mode = "demo", headers = {}) {
      const r = await t.call("POST", "/api/session", { json: { mode, acceptedDisclosure: true }, headers });
      if (r.status !== 201) throw new Error(`session create failed ${r.status} ${await r.text()}`);
      return ((await r.json()) as { token: string }).token;
    },
    async sweep() {
      return sweep(app.deps, await getConfig(app.deps));
    },
    async settle() {
      for (let i = 0; i < 5; i++) {
        await app.queue.drain();
        await new Promise((r) => setTimeout(r, 5));
      }
    },
  };
  return t;
}

export async function waitForDocs(t: TestApp, token: string, terminal = ["ready", "failed"]) {
  for (let i = 0; i < 200; i++) {
    await t.settle();
    const r = await t.call("GET", "/api/documents", { token });
    const { documents } = (await r.json()) as { documents: { id: string; status: string; error_code: string | null }[] };
    if (documents.every((d) => terminal.includes(d.status))) return documents;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("documents did not settle");
}

export function rowCount(t: TestApp, table: string, where = "1=1", ...params: (string | number)[]) {
  const row = t.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...params) as { n: number };
  return row.n;
}

export async function readSse(res: Response) {
  const text = await res.text();
  const events: { event: string; data: Record<string, unknown> }[] = [];
  for (const block of text.split("\n\n")) {
    const ev = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
  }
  return events;
}

export function one<T = Record<string, unknown>>(t: TestApp, sql: string, ...params: (string | number)[]): T {
  const r = t.db.raw.prepare(sql).get(...params);
  return (r ? { ...r } : undefined) as T;
}
