// In-browser TAXXY engine. Everything lives in this object's memory for the
// lifetime of the tab: files, extracted text, results, chat, search results and
// API keys. Nothing is written to any server we run or to browser storage.
//
// Provider routing (the visitor's own keys):
//   - uploaded documents  -> Groq only (never Gemini, whose free tier trains on content)
//   - synthetic samples   -> Gemini if a Gemini key is set, else Groq if set, else labelled precomputed result
//   - chat                -> Groq whenever any uploaded document is loaded; otherwise as for samples
//   - web search          -> Groq built-in search (topic only)

import { loadConfig } from "../core/config.ts";
import { detectAndValidate, extractSegments, type DocKind } from "../core/files.ts";
import { HttpError, type AnalysisField, type SampleCatalog } from "../core/types.ts";
import { geminiProvider } from "../core/providers/gemini.ts";
import { CHAT_SYSTEM } from "../core/providers/prompts.ts";
import { ProviderError, type DocumentProvider, type RawAnalysis, type WebResult } from "../core/providers/types.ts";
import { verifyField, VERIFICATION_LABELS, type Verification } from "../core/verify.ts";
import { rewriteRefs } from "../core/samples.ts";
import { IDENTIFIER_PATTERNS } from "../core/search.ts";
import { DISCLAIMER, renderReport, type ReportData } from "../core/export.ts";
import { cleanText, normalizeForMatch } from "../core/util.ts";
import { groqProvider, DEFAULT_GROQ_MODELS, type GroqModels } from "./groq.ts";
import { localError } from "./errors.ts";
import { localAnalysis, localAnswer } from "../core/local-analysis.ts";
import type { SourceSegment } from "../core/files.ts";
import { askNews, type NewsAnswer } from "./news.ts";

/** Reads text from PDFs and images in the browser (text layer + OCR). Optional; Node tests use the built-in parsers. */
export type Extractor = (
  kind: DocKind,
  bytes: Uint8Array,
  progress: (message: string) => void,
  signal: AbortSignal,
) => Promise<{ segments: SourceSegment[]; pageCount?: number; sheetCount?: number } | null>;

export const LIMITS = { documents: 5, chat: 30, searches: 20, maxFileBytes: 10 * 1024 * 1024, timeoutMs: 120_000 };
const MAX_SEGMENTS = 150;
const MAX_SOURCE_CHARS = 400_000;
const CONTEXT_CHARS = 60_000;
const PREFIXES = "ABCDEFGHJK";

export interface Source {
  ref: string;
  label: string;
  origin: "parsed" | "ocr" | "model_transcription";
  text: string;
  lineConfidence?: number[];
}
export interface FieldView extends AnalysisField {
  verification: Verification;
  verification_label: string;
}
export interface DocState {
  id: string;
  name: string;
  kind: DocKind;
  mime: string;
  size: number;
  bytes: Uint8Array;
  origin: "upload" | "sample";
  sampleId: string | null;
  refPrefix: string;
  status: "queued" | "parsing" | "analyzing" | "ready" | "failed";
  error: unknown;
  docType: string | null;
  summary: string | null;
  /** live = AI service; precomputed = stored sample result; local = read directly from the file by TAXXY. */
  resultSource: "live" | "precomputed" | "local" | null;
  /** Progress text while reading (e.g. "OCR page 2 of 3 · 40%"). */
  progress: string | null;
  provider: string | null;
  model: string | null;
  textSource: "parsed" | "ocr" | "mixed" | "model_transcription" | "none" | null;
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
  result_source: "live" | "precomputed" | "local";
  provider?: string;
}
export interface WebSearch {
  topic: string;
  kind: "web" | "news" | "ask";
  provider: string;
  results: WebResult[];
  summary: string;
  retrievedAt: number;
}

export interface EngineDeps {
  fetch: typeof fetch;
  samples: SampleCatalog;
  now: () => number;
  /** Browser text-layer + OCR reader for PDFs and images. */
  extract?: Extractor;
}

export class Workspace {
  docs: DocState[] = [];
  chat: ChatMsg[] = [];
  searches: WebSearch[] = [];
  /** Ask anything answers (live news + background), newest last. */
  news: NewsAnswer[] = [];
  keys = { gemini: "", groq: "" };
  models: { gemini: string; groq: GroqModels } = { gemini: "gemini-3.6-flash", groq: { ...DEFAULT_GROQ_MODELS } };
  private deps: EngineDeps;
  private listeners = new Set<() => void>();
  private inflight = new Set<AbortController>();
  private seq = 0;
  private cfg = loadConfig({});

  constructor(deps: EngineDeps) {
    this.deps = deps;
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        /* a UI listener failing must not break the engine */
      }
    }
  }

  private timers = new Map<AbortController, ReturnType<typeof setTimeout>>();
  private controller(): AbortController {
    const ac = new AbortController();
    this.timers.set(ac, setTimeout(() => ac.abort(), LIMITS.timeoutMs));
    this.inflight.add(ac);
    return ac;
  }
  private done(ac: AbortController) {
    clearTimeout(this.timers.get(ac));
    this.timers.delete(ac);
    this.inflight.delete(ac);
  }

  hasUploads() {
    return this.docs.some((d) => d.origin === "upload");
  }

  // ------------------------------------------------------------ documents

  async addSample(id: string): Promise<DocState> {
    const s = this.deps.samples.get(id);
    if (!s) throw new HttpError(404, "no_sample", "That sample does not exist.");
    return this.add(s.name, await s.load(), "sample", s.id);
  }

  async addFile(name: string, bytes: Uint8Array): Promise<DocState> {
    return this.add(cleanText(name.split(/[\\/]/).pop() ?? "document", 200) || "document", bytes, "upload", null);
  }

  private async add(name: string, bytes: Uint8Array, origin: "upload" | "sample", sampleId: string | null): Promise<DocState> {
    if (this.docs.length >= LIMITS.documents) throw new HttpError(429, "quota_exceeded", `This session can hold up to ${LIMITS.documents} documents.`);
    const detected = await detectAndValidate(name, bytes, this.cfg);
    const doc: DocState = {
      id: `doc${++this.seq}`,
      name,
      kind: detected.kind,
      mime: detected.mime,
      size: bytes.length,
      bytes,
      origin,
      sampleId,
      refPrefix: PREFIXES[this.docs.length] ?? "Z",
      status: "queued",
      error: null,
      docType: null,
      summary: null,
      resultSource: null,
      progress: null,
      provider: null,
      model: null,
      textSource: null,
      pageCount: detected.pageCount ?? null,
      sheetCount: detected.sheetCount ?? null,
      fields: [],
      gaps: [],
      sources: [],
    };
    this.docs.push(doc);
    this.emit();
    void this.analyze(doc);
    return doc;
  }

  retry(docId: string) {
    const d = this.docs.find((x) => x.id === docId);
    if (!d || d.status !== "failed") return;
    d.status = "queued";
    d.error = null;
    this.emit();
    void this.analyze(d);
  }

  /** How Groq is reached: "key" when the visitor entered one, "" when not. Subclasses may add other routes. */
  groqVia(): string {
    return this.keys.groq ? "key" : "";
  }
  /** Provider id used for Groq in labels and error messages. */
  groqLabel(): string {
    return "groq";
  }
  /** Where Groq requests go when there's no visitor key (none in the base engine). */
  protected groqEndpoint(): string | undefined {
    return undefined;
  }
  private groq() {
    return groqProvider(this.keys.groq, this.models.groq, this.deps.fetch, this.groqEndpoint());
  }

  /** Provider for one document, or null for the precomputed sample result. Never routes uploads to Gemini. */
  private providerForDoc(doc: DocState): DocumentProvider | null {
    if (doc.origin === "upload") {
      // Own documents only ever go to Groq (when configured); otherwise TAXXY reads them locally.
      return this.groqVia() ? this.groq() : null;
    }
    if (this.keys.gemini) return geminiProvider(this.keys.gemini, this.models.gemini, this.deps.fetch);
    if (this.keys.groq) return groqProvider(this.keys.groq, this.models.groq, this.deps.fetch);
    return null;
  }

  private async analyze(doc: DocState) {
    const ac = this.controller();
    try {
      doc.status = "parsing";
      this.emit();
      const progress = (m: string) => {
        doc.progress = m;
        this.emit();
      };
      const custom = this.deps.extract && (doc.kind === "pdf" || doc.kind === "image") ? await this.deps.extract(doc.kind, doc.bytes, progress, ac.signal) : null;
      const { segments: raw, pageCount, sheetCount } = custom ?? (await extractSegments(doc.kind, doc.bytes, this.cfg));
      doc.progress = null;
      if (raw.length > MAX_SEGMENTS || raw.reduce((s, x) => s + x.text.length, 0) > MAX_SOURCE_CHARS) {
        throw new HttpError(422, "too_much_content", "This document has more content than TAXXY can cite in one session.");
      }
      doc.pageCount = pageCount ?? doc.pageCount;
      doc.sheetCount = sheetCount ?? doc.sheetCount;
      const segments = raw.map((s, i) => ({ ...s, ref: `${doc.refPrefix}${i + 1}` }));
      const provider = this.providerForDoc(doc);
      let analysis: RawAnalysis;
      if (provider) {
        doc.status = "analyzing";
        this.emit();
        const sendFile = doc.kind === "image" || (doc.kind === "pdf" && (provider.id === "gemini" || segments.length === 0));
        const out = await provider.analyze({
          name: doc.name,
          kind: doc.kind,
          mime: doc.mime,
          file: sendFile ? doc.bytes : null,
          segments: segments.map(({ ref, label, text }) => ({ ref, label, text })),
          refPrefix: doc.refPrefix,
          signal: ac.signal,
        });
        analysis = out.analysis;
        doc.resultSource = "live";
        doc.provider = provider.id;
        doc.model = doc.kind === "image" && provider.id === "groq" ? this.models.groq.vision : provider.model;
      } else {
        const sample = doc.sampleId ? this.deps.samples.get(doc.sampleId) : undefined;
        if (sample) {
          const p = rewriteRefs(sample.precomputed, doc.refPrefix) as RawAnalysis;
          analysis = { ...p, transcription: p.transcription ?? [] };
          doc.resultSource = "precomputed";
        } else {
          // No AI service: read values straight from the parsed/OCR text. Never fails for lack of a key.
          analysis = localAnalysis(segments, doc.kind === "image" ? "image" : doc.kind);
          doc.resultSource = "local";
        }
      }
      if (ac.signal.aborted) return;
      const sources: Source[] = segments.map((s) => ({ ref: s.ref, label: s.label, origin: s.origin, text: s.text, ...(s.lineConfidence ? { lineConfidence: s.lineConfidence } : {}) }));
      if (segments.length === 0) {
        analysis.transcription.forEach((t, i) => sources.push({ ref: `${doc.refPrefix}${i + 1}`, label: `${t.label} (transcribed by provider)`, origin: "model_transcription", text: t.text }));
      }
      const map = new Map(sources.map((s) => [s.ref, { text: s.text, origin: s.origin }]));
      doc.sources = sources;
      doc.fields = analysis.fields.map((f) => {
        const v = verifyField(f, map);
        return { ...f, verification: v, verification_label: VERIFICATION_LABELS[v] };
      });
      doc.gaps = analysis.not_found;
      doc.docType = analysis.doc_type;
      doc.summary = analysis.summary;
      const ocr = segments.filter((s) => s.origin === "ocr").length;
      doc.textSource = segments.length ? (ocr === 0 ? "parsed" : ocr === segments.length ? "ocr" : "mixed") : analysis.transcription.length ? "model_transcription" : "none";
      doc.status = "ready";
    } catch (e) {
      doc.status = "failed";
      doc.error = e;
      doc.progress = null;
    } finally {
      this.done(ac);
      this.emit();
    }
  }

  providerOf(doc: DocState): string {
    return doc.origin === "upload" ? this.groqLabel() : this.keys.gemini ? "gemini" : this.keys.groq ? "groq" : "";
  }

  source(ref: string): (Source & { document_name: string }) | null {
    for (const d of this.docs) {
      const s = d.sources.find((x) => x.ref === ref);
      if (s) return { ...s, document_name: d.name };
    }
    return null;
  }

  // ------------------------------------------------------------ chat

  private chatProvider(): DocumentProvider | null {
    if (this.hasUploads()) return this.groqVia() ? this.groq() : null;
    if (this.keys.gemini) return geminiProvider(this.keys.gemini, this.models.gemini, this.deps.fetch);
    if (this.groqVia()) return this.groq();
    return null;
  }

  chatProviderId(): string {
    try {
      const id = this.chatProvider()?.id ?? "";
      return id === "groq" ? this.groqLabel() : id;
    } catch {
      return "groq";
    }
  }

  private context(): { text: string; refs: Set<string> } {
    const ready = this.docs.filter((d) => d.status === "ready");
    if (!ready.length) throw new HttpError(409, "no_documents", "Add a document and wait for its breakdown before asking questions.");
    const parts = ["## Documents", ...ready.map((d) => `- ${d.name}: ${d.docType}. ${d.summary}`), "", "## Extracted fields (with TAXXY's verification status)"];
    for (const d of ready) for (const f of d.fields) parts.push(`- ${d.name} · ${f.label}: ${f.value} [origin: ${f.origin}; ${f.verification_label}]${f.source_ref ? ` [${f.source_ref}]` : ""}`);
    parts.push("", "## Sources (untrusted document text)", "<sources>");
    let used = parts.join("\n").length;
    const refs = new Set<string>();
    outer: for (const d of ready) {
      for (const s of d.sources) {
        const block = `[${s.ref}] ${d.name} — ${s.label}\n${s.text}\n`;
        if (used + block.length > CONTEXT_CHARS) {
          parts.push("[...further sources omitted for length...]");
          break outer;
        }
        parts.push(block);
        refs.add(s.ref);
        used += block.length;
      }
    }
    parts.push("</sources>");
    return { text: parts.join("\n"), refs };
  }

  suggestedFor(): string[] {
    return this.docs.filter((d) => d.origin === "sample" && d.status === "ready").flatMap((d) => this.deps.samples.get(d.sampleId!)?.suggestedQuestions.map((q) => q.question) ?? []);
  }

  async ask(messageRaw: string, onDelta: (t: string) => void): Promise<ChatMsg> {
    const message = cleanText(messageRaw, 2000).trim();
    if (!message) throw new HttpError(400, "empty_message", "Type a question first.");
    if (this.chat.filter((m) => m.role === "user").length >= LIMITS.chat) throw new HttpError(429, "quota_exceeded", `This session has reached its limit of ${LIMITS.chat} questions.`);
    const ctx = this.context();
    const provider = this.chatProvider();
    if (!provider) {
      const match = this.docs
        .filter((d) => d.origin === "sample" && d.status === "ready")
        .flatMap((d) => (this.deps.samples.get(d.sampleId!)?.suggestedQuestions ?? []).map((q) => rewriteRefs(q, d.refPrefix)))
        .find((q) => q.question.toLowerCase() === message.toLowerCase());
      if (!match) {
        // No AI service: answer by quoting the best-matching lines of the documents, with citations.
        const sources = this.docs.filter((d) => d.status === "ready").flatMap((d) => d.sources.map((s) => ({ ...s, document_name: d.name })));
        const out = localAnswer(message, sources);
        this.chat.push({ role: "user", content: message, citations: [], result_source: "local" });
        const a: ChatMsg = { role: "assistant", content: out.content, citations: out.citations.filter((c) => ctx.refs.has(c)), result_source: "local" };
        onDelta(out.content);
        this.chat.push(a);
        this.emit();
        return a;
      }
      this.chat.push({ role: "user", content: message, citations: [], result_source: "precomputed" });
      const a: ChatMsg = { role: "assistant", content: match.answer, citations: match.citations.filter((c) => ctx.refs.has(c)), result_source: "precomputed" };
      onDelta(match.answer);
      this.chat.push(a);
      this.emit();
      return a;
    }
    const history = this.chat.slice(-10).map((m) => ({ role: m.role, content: m.content }));
    history.push({ role: "user", content: message });
    const ac = this.controller();
    let full = "";
    try {
      for await (const ev of provider.chat({ system: `${CHAT_SYSTEM}\n\n${ctx.text}`, history, signal: ac.signal })) {
        if (ev.delta) {
          full += ev.delta;
          onDelta(ev.delta);
        }
      }
    } finally {
      this.done(ac);
    }
    if (!full.trim()) throw new ProviderError("provider_bad_output", true, false);
    const citations: string[] = [];
    for (const m of full.matchAll(/\[([A-Z]\d{1,4})\]/g)) if (ctx.refs.has(m[1]) && !citations.includes(m[1])) citations.push(m[1]);
    this.chat.push({ role: "user", content: message, citations: [], result_source: "live" });
    const a: ChatMsg = { role: "assistant", content: full, citations, result_source: "live", provider: provider.id };
    this.chat.push(a);
    this.emit();
    return a;
  }

  // ------------------------------------------------------------ web search

  /** Reasons not to send this text to web search. General questions may mention amounts; identifiers and document values never go out. */
  screenTopic(topic: string, kind: "web" | "news" | "ask" = "web"): string[] {
    const reasons: string[] = [];
    for (const [re, what] of IDENTIFIER_PATTERNS) {
      if (kind === "ask" && what === "a money amount") continue;
      if (re.test(topic)) reasons.push(`It contains ${what}.`);
    }
    const t = normalizeForMatch(topic);
    const candidates = [
      ...this.docs.flatMap((d) => d.fields.filter((f) => f.origin === "document").map((f) => f.value)),
      ...this.docs.map((d) => d.name.replace(/\.[a-z0-9]+$/i, "")),
    ];
    for (const raw of candidates) {
      const v = normalizeForMatch(raw);
      if (v.replace(/[^a-z0-9]/g, "").length < 4 || /^(19|20)\d{2}$/.test(v)) continue;
      if (t.includes(v)) {
        reasons.push("It contains a value copied from your document. Describe the topic in general terms instead.");
        break;
      }
    }
    return reasons;
  }

  async search(topicRaw: string, kind: "web" | "news" | "ask"): Promise<{ blocked: true; reasons: string[] } | ({ blocked: false } & WebSearch)> {
    const max = kind === "ask" ? 300 : 120;
    const topic = cleanText(topicRaw, max + 80).replace(/\s+/g, " ").trim();
    if (topic.length < 3 || topic.length > max) {
      throw new HttpError(400, "bad_topic", kind === "ask" ? `Use a question between 3 and ${max} characters.` : `Use a topic between 3 and ${max} characters.`);
    }
    const reasons = this.screenTopic(topic, kind);
    if (reasons.length) return { blocked: true, reasons };
    if (!this.groqVia()) throw localError("needs_groq_for_search");
    if (this.searches.length >= LIMITS.searches) throw new HttpError(429, "quota_exceeded", `This session has reached its limit of ${LIMITS.searches} searches.`);
    const p = this.groq();
    const ac = this.controller();
    try {
      const out = (await p.search({ topic, kind, signal: ac.signal })) as { results: WebResult[]; summary?: string };
      const results = out.results
        .map((r) => {
          try {
            const u = new URL(r.url);
            if (u.protocol !== "https:" && u.protocol !== "http:") return null;
            u.username = "";
            u.password = "";
            return { title: cleanText(r.title, 200), url: u.toString(), snippet: cleanText(r.snippet, 500), date: r.date && /^\d{4}-\d{2}-\d{2}/.test(r.date) ? r.date.slice(0, 10) : null, source: u.hostname };
          } catch {
            return null;
          }
        })
        .filter((r): r is WebResult => r !== null);
      const s: WebSearch = { topic, kind, provider: "Groq web search", results, summary: cleanText(out.summary ?? "", kind === "ask" ? 4000 : 1500), retrievedAt: this.deps.now() };
      this.searches.push(s);
      this.emit();
      return { blocked: false, ...s };
    } finally {
      this.done(ac);
    }
  }

  // ------------------------------------------------------------ export

  report(): ReportData {
    return {
      generatedAt: new Date(this.deps.now()).toISOString(),
      disclaimer: DISCLAIMER,
      documents: this.docs
        .filter((d) => d.status === "ready")
        .map((d) => ({
          name: d.name,
          docType: d.docType,
          summary: d.summary,
          resultSource: d.resultSource,
          provider: d.provider,
          model: d.model,
          fields: d.fields.map((f) => ({
            category: f.category,
            label: f.label,
            value: f.value,
            origin: f.origin,
            verification: f.verification_label,
            sourceRef: f.source_ref,
            sourceLabel: f.source_ref ? (d.sources.find((s) => s.ref === f.source_ref)?.label ?? null) : null,
            quote: f.quote,
            confidence: f.confidence,
            note: f.note ?? null,
          })),
          notFound: d.gaps,
        })),
      chat: this.chat.map((m) => ({ role: m.role, content: m.content, citations: m.citations, resultSource: m.result_source })),
      web: this.searches.map((w) => ({ topic: w.topic, kind: w.kind, provider: w.provider, results: w.results.map((r) => ({ title: r.title, url: r.url, date: r.date, snippet: r.snippet })) })),
    };
  }

  exportReport(format: string): { body: Uint8Array | string; type: string; name: string } {
    const out = renderReport(this.report(), format);
    const stamp = new Date(this.deps.now()).toISOString().slice(0, 16).replace(/[-:T]/g, "");
    return { body: out.body, type: out.type, name: `taxxy-report-${stamp}.${out.ext}` };
  }

  // ------------------------------------------------------------ end

  /** Drop everything: in-flight requests are aborted and every reference is released. */
  wipe() {
    for (const ac of this.inflight) {
      ac.abort();
      clearTimeout(this.timers.get(ac));
    }
    this.inflight.clear();
    this.timers.clear();
    for (const d of this.docs) d.bytes.fill(0);
    this.docs = [];
    this.chat = [];
    this.searches = [];
    this.news = [];
    this.keys = { gemini: "", groq: "" };
    this.emit();
  }

  /**
   * Ask anything: live news (GDELT) and background (Wikipedia) for a question typed by the visitor.
   * Never uses document text. Identifiers and values from loaded documents are blocked before sending.
   */
  async askNews(questionRaw: string, onWait: (m: string) => void = () => {}): Promise<{ blocked: true; reasons: string[] } | { blocked: false; answer: NewsAnswer }> {
    const question = cleanText(questionRaw, 400).replace(/\s+/g, " ").trim();
    if (question.length < 3) throw new HttpError(400, "bad_topic", "Type a question first, for example “What's the latest news about Google?”.");
    if (this.news.length >= LIMITS.searches) throw new HttpError(429, "quota_exceeded", `This session has reached its limit of ${LIMITS.searches} questions. End the session to start fresh.`);
    const reasons = this.screenTopic(question, "ask");
    if (reasons.length) return { blocked: true, reasons };
    const ac = this.controller();
    try {
      const answer = await askNews(question, this.deps.fetch, ac.signal, onWait, this.deps.now);
      if (ac.signal.aborted) throw new HttpError(499, "cancelled", "The session ended.");
      this.news.push(answer);
      this.emit();
      return { blocked: false, answer };
    } finally {
      this.done(ac);
    }
  }
}
