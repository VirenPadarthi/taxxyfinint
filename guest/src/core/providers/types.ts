import type { AnalysisField } from "../types.ts";
import { CATEGORIES } from "./prompts.ts";
import { cleanText } from "../util.ts";

export interface Usage {
  inTokens: number;
  outTokens: number;
  requests?: number;
}

export interface RawAnalysis {
  doc_type: string;
  summary: string;
  fields: AnalysisField[];
  not_found: { item: string; reason: string }[];
  transcription: { label: string; text: string }[];
}

export interface AnalyzeInput {
  name: string;
  kind: string;
  mime: string;
  file: Uint8Array | null; // attached only for PDF/image
  segments: { ref: string; label: string; text: string }[];
  refPrefix: string;
  signal: AbortSignal;
}

export interface ChatInput {
  system: string;
  history: { role: "user" | "assistant"; content: string }[];
  signal: AbortSignal;
}

export interface DocumentProvider {
  id: string; // "gemini" | "openai" | "fixture"
  label: string;
  model: string;
  analyze(input: AnalyzeInput): Promise<{ analysis: RawAnalysis; usage: Usage }>;
  chat(input: ChatInput): AsyncGenerator<{ delta?: string; usage?: Usage }>;
}

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
  date: string | null;
  source: string;
}

export interface SearchProviderImpl {
  id: string; // "perplexity" | "gemini" | "openai" | "fixture"
  label: string;
  search(input: { topic: string; kind: "web" | "news" | "ask"; signal: AbortSignal }): Promise<{ results: WebResult[]; usage: Usage }>;
}

/** Provider failure classification. `retryable` drives the job back-off; `uncertain` means the provider may have processed the request. */
export class ProviderError extends Error {
  code: string;
  retryable: boolean;
  uncertain: boolean;
  /** HTTP status from the provider, when there was one. */
  status?: number;
  /** Provider's own short error text (never contains our prompt), for display to the person who owns the key. */
  detail?: string;
  constructor(code: string, retryable: boolean, uncertain: boolean, status?: number, detail?: string) {
    super(code);
    this.code = code;
    this.retryable = retryable;
    this.uncertain = uncertain;
    this.status = status;
    this.detail = detail;
  }
}

export function classifyHttp(status: number, detail?: string): ProviderError {
  if (status === 429) return new ProviderError("provider_rate_limited", true, false, status, detail);
  if (status === 413) return new ProviderError("provider_too_large", false, false, status, detail);
  if (status === 408 || status >= 500) return new ProviderError("provider_unavailable", true, status >= 500, status, detail);
  if (status === 401 || status === 403) return new ProviderError("provider_auth", false, false, status, detail);
  if (status === 404) return new ProviderError("provider_model_unavailable", false, false, status, detail);
  return new ProviderError("provider_rejected", false, false, status, detail);
}

/** Read a provider error body and return a short, single-line message (or undefined). */
export async function providerErrorDetail(res: Response): Promise<string | undefined> {
  try {
    const text = (await res.text()).slice(0, 4000);
    const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    const msg = typeof j.error === "string" ? j.error : (j.error?.message ?? j.message);
    return msg ? cleanText(msg, 240).replace(/\s+/g, " ").trim() : undefined;
  } catch {
    return undefined;
  }
}

export function classifyFetchError(e: unknown, signal: AbortSignal): ProviderError {
  if (e instanceof ProviderError) return e;
  if (signal.aborted) return new ProviderError("provider_timeout", true, true);
  return new ProviderError("provider_network", true, true);
}

/** Strictly validate and clamp a model's JSON output. Anything malformed is dropped, not trusted. */
export function validateAnalysis(input: unknown): RawAnalysis {
  if (!input || typeof input !== "object") throw new ProviderError("provider_bad_output", false, false);
  const o = input as Record<string, unknown>;
  const fields: AnalysisField[] = [];
  const cats = new Set<string>(CATEGORIES);
  for (const f of Array.isArray(o.fields) ? o.fields.slice(0, 60) : []) {
    if (!f || typeof f !== "object") continue;
    const r = f as Record<string, unknown>;
    const label = cleanText(r.label, 120).trim();
    const value = cleanText(r.value, 400).trim();
    if (!label || !value) continue;
    const origin = r.origin === "calculated" || r.origin === "interpretation" ? r.origin : "document";
    const category = typeof r.category === "string" && cats.has(r.category.toLowerCase()) ? r.category.toLowerCase() : "other";
    let formula: AnalysisField["formula"] = null;
    if (r.formula && typeof r.formula === "object") {
      const fm = r.formula as Record<string, unknown>;
      if (["sum", "difference", "product", "ratio"].includes(String(fm.op)) && Array.isArray(fm.inputs)) {
        formula = {
          op: fm.op as "sum",
          inputs: fm.inputs.slice(0, 50).map((x) => cleanText(x, 60)).filter(Boolean),
        };
      }
    }
    const conf = Number(r.confidence);
    fields.push({
      category,
      label,
      value,
      origin,
      confidence: Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0.5,
      source_ref: typeof r.source_ref === "string" && /^[A-Z]\d{1,4}$/.test(r.source_ref.trim()) ? r.source_ref.trim() : null,
      quote: cleanText(r.quote, 400).trim() || null,
      formula,
      note: cleanText(r.note, 300).trim() || null,
    });
  }
  const not_found = (Array.isArray(o.not_found) ? o.not_found.slice(0, 20) : [])
    .map((x) => {
      const r = (x ?? {}) as Record<string, unknown>;
      return { item: cleanText(r.item, 120).trim(), reason: cleanText(r.reason, 300).trim() };
    })
    .filter((x) => x.item);
  const transcription = (Array.isArray(o.transcription) ? o.transcription.slice(0, 60) : [])
    .map((x) => {
      const r = (x ?? {}) as Record<string, unknown>;
      return { label: cleanText(r.label, 80).trim() || "Page", text: cleanText(r.text, 20000) };
    })
    .filter((x) => x.text.trim());
  return {
    doc_type: cleanText(o.doc_type, 60).trim() || "Document",
    summary: cleanText(o.summary, 800).trim(),
    fields,
    not_found,
    transcription,
  };
}

export function parseJsonLoose(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(t);
  } catch {
    throw new ProviderError("provider_bad_output", false, false);
  }
}

/** Parse a text/event-stream body into data payloads. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + (buf[idx] === "\r" ? 4 : 2));
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (data) yield data;
    }
  }
  if (buf.trim().startsWith("data:")) yield buf.trim().slice(5).trimStart();
}
