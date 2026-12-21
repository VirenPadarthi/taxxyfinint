// Types for engine.js, the bundled TAXXY document engine (source: guest/src/browser/sdk.ts).
// Regenerate engine.js with `node guest/scripts/build-engine.mjs`.
// guest/test/sdk-types.check.ts fails the build if these drift from the real engine.

export type Verification =
  | "found_in_parsed_text"
  | "found_in_transcription"
  | "quote_not_found"
  | "value_not_in_quote"
  | "no_source"
  | "recomputed_ok"
  | "recompute_mismatch"
  | "not_recomputable"
  | "interpretation";

export interface FieldView {
  category: string;
  label: string;
  value: string;
  origin: "document" | "calculated" | "interpretation";
  confidence: number;
  source_ref: string | null;
  quote: string | null;
  formula?: { op: "sum" | "difference" | "product" | "ratio"; inputs: string[] } | null;
  note?: string | null;
  verification: Verification;
  verification_label: string;
}

export interface Source {
  ref: string;
  label: string;
  origin: "parsed" | "model_transcription";
  text: string;
}

export interface DocState {
  id: string;
  name: string;
  kind: "pdf" | "image" | "text" | "csv" | "xlsx";
  mime: string;
  size: number;
  origin: "upload" | "sample";
  sampleId: string | null;
  status: "queued" | "parsing" | "analyzing" | "ready" | "failed";
  error: unknown;
  docType: string | null;
  summary: string | null;
  resultSource: "live" | "precomputed" | null;
  provider: string | null;
  model: string | null;
  pageCount: number | null;
  sheetCount: number | null;
  fields: FieldView[];
  gaps: { item: string; reason: string }[];
  sources: Source[];
}

export interface ChatMsg {
  role: "user" | "assistant";
  content: string;
  citations: string[];
  result_source: "live" | "precomputed";
  provider?: string;
}

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
  date: string | null;
  source: string;
}

export interface WebSearch {
  topic: string;
  kind: "web" | "news" | "ask";
  provider: string;
  results: WebResult[];
  summary: string;
  retrievedAt: number;
}

export type SearchOutcome = { blocked: true; reasons: string[] } | ({ blocked: false } & WebSearch);

export interface FriendlyError {
  code: string;
  title: string;
  message: string;
  hint?: string;
  retryable: boolean;
  ref: string;
  detail?: string;
}

export declare class Workspace {
  docs: DocState[];
  chat: ChatMsg[];
  searches: WebSearch[];
  keys: { gemini: string; groq: string };
  relayUrl: string;
  onChange(fn: () => void): () => boolean;
  hasUploads(): boolean;
  addSample(id: string): Promise<DocState>;
  addFile(name: string, bytes: Uint8Array): Promise<DocState>;
  retry(docId: string): void;
  groqVia(): "key" | "relay" | "";
  groqLabel(): "groq" | "relay";
  providerOf(doc: DocState): string;
  chatProviderId(): string;
  source(ref: string): (Source & { document_name: string }) | null;
  suggestedFor(): string[];
  ask(message: string, onDelta: (t: string) => void): Promise<ChatMsg>;
  search(topic: string, kind: "web" | "news" | "ask"): Promise<SearchOutcome>;
  exportReport(format: "json" | "md" | "csv" | "xlsx"): { body: Uint8Array | string; type: string; name: string };
  wipe(): void;
}

export interface SampleInfo {
  id: string;
  name: string;
  description: string;
}

export declare const LIMITS: { documents: number; chat: number; searches: number; maxFileBytes: number; timeoutMs: number };
export declare const SUPPORTED_SUMMARY: { label: string; ext: string; note: string }[];
export declare const DISCLAIMER: string;
export declare function toFriendly(e: unknown, provider?: string): FriendlyError;
export declare function sampleList(): SampleInfo[];
export declare function createWorkspace(relayUrl: string): Workspace;
