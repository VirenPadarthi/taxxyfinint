// Platform-neutral interfaces. The shapes match the subset of Cloudflare D1 and
// R2 bindings that TAXXY uses, so the Worker passes its bindings straight in and
// the Node test harness supplies SQLite/filesystem implementations.

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: { changes?: number; rows_written?: number; rows_read?: number };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface Db {
  prepare(sql: string): D1PreparedStatement;
  /** Executes statements in one transaction (D1 batch semantics). */
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

export interface StoredObject {
  arrayBuffer(): Promise<ArrayBuffer>;
  size: number;
  httpMetadata?: { contentType?: string };
}

export interface BlobStore {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string }; sha256?: string },
  ): Promise<unknown>;
  get(key: string): Promise<StoredObject | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options: { prefix: string; limit?: number; cursor?: string }): Promise<{
    objects: { key: string }[];
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface JobQueue {
  send(message: { jobId: string }): Promise<void>;
}

export type Clock = () => number;

/** Background work hook (ctx.waitUntil on Workers, a tracked promise in Node). */
export type Defer = (promise: Promise<unknown>) => void;

export interface Deps {
  db: Db;
  store: BlobStore;
  queue: JobQueue;
  env: Record<string, string | undefined>;
  now: Clock;
  defer: Defer;
  fetch: typeof fetch;
  /** Static synthetic sample files (bytes) keyed by sample id. */
  samples: SampleCatalog;
  log: Logger;
  /** Test/dev injection point. When a key is present it replaces env-based provider selection. */
  providers?: { doc?: import("./providers/types.ts").DocumentProvider | null; search?: import("./providers/types.ts").SearchProviderImpl | null };
  /** Secret used to key per-client rate-limit hashes. */
}

export interface Logger {
  /** Event names and small scalar metadata only. Never document text, prompts or credentials. */
  event(name: string, meta?: Record<string, string | number | boolean | null>): void;
}

export interface SampleFile {
  id: string;
  name: string;
  mime: string;
  description: string;
  load(): Promise<Uint8Array>;
  precomputed: PrecomputedAnalysis;
  suggestedQuestions: { question: string; answer: string; citations: string[] }[];
}

export interface SampleCatalog {
  list(): SampleFile[];
  get(id: string): SampleFile | undefined;
}

export interface PrecomputedAnalysis {
  doc_type: string;
  summary: string;
  fields: AnalysisField[];
  not_found: { item: string; reason: string }[];
}

export type FieldOrigin = "document" | "calculated" | "interpretation";

export interface AnalysisField {
  category: string;
  label: string;
  value: string;
  origin: FieldOrigin;
  confidence: number;
  source_ref: string | null;
  quote: string | null;
  formula?: { op: "sum" | "difference" | "product" | "ratio"; inputs: string[] } | null;
  note?: string | null;
}

export class HttpError extends Error {
  status: number;
  code: string;
  publicMessage: string;
  constructor(status: number, code: string, publicMessage: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.publicMessage = publicMessage;
  }
}
