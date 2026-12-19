// Local adapters: SQLite (node:sqlite) behind the D1 interface, a filesystem
// object store behind the R2 interface, and an in-process job queue.
// Used for development, automated tests and the local browser tests.

import { DatabaseSync, type StatementSync } from "node:sqlite";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BlobStore, D1PreparedStatement, D1Result, Db, JobQueue, Logger } from "../core/types.ts";

type SqlValue = null | number | bigint | string | Uint8Array;
const norm = (v: unknown): SqlValue => {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "string" || typeof v === "bigint" || v instanceof Uint8Array) return v;
  return String(v);
};

class SqliteStatement implements D1PreparedStatement {
  private db: DatabaseSync;
  private sql: string;
  private params: SqlValue[];
  constructor(db: DatabaseSync, sql: string, params: SqlValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...values: unknown[]) {
    return new SqliteStatement(this.db, this.sql, values.map(norm));
  }
  private stmt(): StatementSync {
    return this.db.prepare(this.sql);
  }
  runSync(): D1Result {
    const info = this.stmt().run(...this.params);
    return { results: [], success: true, meta: { changes: Number(info.changes) } };
  }
  async first<T>(): Promise<T | null> {
    const row = this.stmt().get(...this.params);
    return (row ? { ...row } : null) as T | null;
  }
  async all<T>(): Promise<D1Result<T>> {
    const rows = this.stmt().all(...this.params).map((r) => ({ ...r }));
    return { results: rows as T[], success: true, meta: {} };
  }
  async run(): Promise<D1Result> {
    return this.runSync();
  }
}

export class SqliteDb implements Db {
  raw: DatabaseSync;
  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;");
  }
  prepare(sql: string) {
    return new SqliteStatement(this.raw, sql);
  }
  async batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    // Synchronous BEGIN..COMMIT: no other async work can interleave (D1 batch = one transaction).
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const out = statements.map((s) => (s as SqliteStatement).runSync());
      this.raw.exec("COMMIT");
      return out;
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
  }
  migrate(dir: string) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) this.raw.exec(readFileSync(join(dir, f), "utf8"));
  }
  close() {
    this.raw.close();
  }
}

export class FsBlobStore implements BlobStore {
  root: string;
  constructor(root: string) {
    this.root = root;
    mkdirSync(root, { recursive: true });
  }
  private p(key: string) {
    return join(this.root, encodeURIComponent(key));
  }
  async put(key: string, value: ArrayBuffer | Uint8Array) {
    writeFileSync(this.p(key), value instanceof Uint8Array ? value : new Uint8Array(value));
  }
  async get(key: string) {
    const path = this.p(key);
    if (!existsSync(path)) return null;
    const buf = readFileSync(path);
    return {
      size: statSync(path).size,
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
    };
  }
  async delete(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) rmSync(this.p(k), { force: true });
  }
  async list({ prefix, limit = 1000 }: { prefix: string; limit?: number }) {
    const keys = readdirSync(this.root)
      .map((f) => decodeURIComponent(f))
      .filter((k) => k.startsWith(prefix))
      .sort();
    return { objects: keys.slice(0, limit).map((key) => ({ key })), truncated: keys.length > limit };
  }
  /** Test helper: every object key currently stored. */
  allKeys() {
    return readdirSync(this.root).map((f) => decodeURIComponent(f));
  }
}

export class LocalQueue implements JobQueue {
  private handler: ((jobId: string) => Promise<unknown>) | null = null;
  private pending = new Set<Promise<unknown>>();
  paused = false;
  sent: string[] = [];
  setHandler(h: (jobId: string) => Promise<unknown>) {
    this.handler = h;
  }
  async send({ jobId }: { jobId: string }) {
    this.sent.push(jobId);
    if (this.paused || !this.handler) return;
    const h = this.handler;
    const p = new Promise((r) => setImmediate(r)).then(() => h(jobId)).catch(() => {});
    this.pending.add(p);
    p.finally(() => this.pending.delete(p));
  }
  async drain() {
    while (this.pending.size) await Promise.all([...this.pending]);
  }
}

export function consoleLogger(): Logger & { events: { name: string; meta?: Record<string, unknown> }[] } {
  const events: { name: string; meta?: Record<string, unknown> }[] = [];
  return {
    events,
    event(name, meta) {
      events.push({ name, meta });
      if (process.env.TAXXY_LOG !== "0") console.log(JSON.stringify({ t: new Date().toISOString(), evt: name, ...(meta ?? {}) }));
    },
  };
}
