// Report exports. Generated server-side from the caller's session only.

import type { Deps } from "./types.ts";
import { HttpError } from "./types.ts";
import { VERIFICATION_LABELS, type Verification } from "./verify.ts";
import { buildXlsx } from "./xlsx.ts";
import { writeZipStore } from "./zip.ts";
import { chatHistory } from "./chat.ts";
import { searchHistory } from "./search.ts";
import { decRows, vaultFor } from "./vault.ts";

export interface ReportData {
  generatedAt: string;
  disclaimer: string;
  documents: {
    name: string;
    docType: string | null;
    summary: string | null;
    resultSource: string | null;
    provider: string | null;
    model: string | null;
    fields: {
      category: string;
      label: string;
      value: string;
      origin: string;
      verification: string;
      sourceRef: string | null;
      sourceLabel: string | null;
      quote: string | null;
      confidence: number;
      note: string | null;
    }[];
    notFound: { item: string; reason: string }[];
  }[];
  chat: { role: string; content: string; citations: string[]; resultSource: string }[];
  web: { topic: string; kind: string; provider: string; results: { title: string; url: string; date: string | null; snippet: string }[] }[];
}

export const DISCLAIMER =
  "TAXXY is an informational tool. Values marked as calculated or interpretation were produced by software or an AI model and may be wrong. Web results are third-party content and are not from your document. This is not tax, legal, accounting or financial advice; confirm anything important with the original document and a qualified professional.";

export async function collectReport(deps: Deps, sessionId: string): Promise<ReportData> {
  const docs = await deps.db
    .prepare("SELECT id, name, doc_type, summary, result_source, provider, model FROM documents WHERE session_id = ?1 AND status = 'ready' ORDER BY created_at")
    .bind(sessionId)
    .all<{ id: string; name: string; doc_type: string; summary: string; result_source: string; provider: string; model: string }>();
  const v = vaultFor(deps.store, sessionId);
  docs.results = await decRows(v, docs.results, ["name", "summary"]);
  const srcRows = await deps.db.prepare("SELECT ref, label FROM sources WHERE session_id = ?1").bind(sessionId).all<{ ref: string; label: string }>();
  const srcLabels = new Map((await decRows(v, srcRows.results, ["label"])).map((r) => [r.ref, r.label]));
  const documents: ReportData["documents"] = [];
  for (const d of docs.results) {
    const f = await deps.db
      .prepare("SELECT category, label, value, origin, verification, source_ref, quote, confidence, note FROM fields WHERE document_id = ?1 AND session_id = ?2 ORDER BY ord")
      .bind(d.id, sessionId)
      .all<{ category: string; label: string; value: string; origin: string; verification: Verification; source_ref: string | null; quote: string | null; confidence: number; note: string | null }>();
    const g = await deps.db
      .prepare("SELECT item, reason FROM gaps WHERE document_id = ?1 AND session_id = ?2")
      .bind(d.id, sessionId)
      .all<{ item: string; reason: string }>();
    f.results = await decRows(v, f.results, ["label", "value", "quote", "note"]);
    g.results = await decRows(v, g.results, ["item", "reason"]);
    documents.push({
      name: d.name,
      docType: d.doc_type,
      summary: d.summary,
      resultSource: d.result_source,
      provider: d.provider,
      model: d.model,
      fields: f.results.map((x) => ({
        category: x.category,
        label: x.label,
        value: x.value,
        origin: x.origin,
        verification: VERIFICATION_LABELS[x.verification] ?? x.verification,
        sourceRef: x.source_ref,
        sourceLabel: x.source_ref ? (srcLabels.get(x.source_ref) ?? null) : null,
        quote: x.quote,
        confidence: x.confidence,
        note: x.note,
      })),
      notFound: g.results,
    });
  }
  const chat = (await chatHistory(deps, sessionId)).map((m) => ({ role: m.role, content: m.content, citations: m.citations, resultSource: m.result_source }));
  const web = (await searchHistory(deps, sessionId)).map((w) => ({
    topic: w.topic,
    kind: w.kind,
    provider: w.provider,
    results: w.results.map((r) => ({ title: r.title, url: r.url, date: r.date, snippet: r.snippet })),
  }));
  return { generatedAt: new Date(deps.now()).toISOString(), disclaimer: DISCLAIMER, documents, chat, web };
}

/** Neutralise spreadsheet formula injection (=, +, -, @, tab, CR at cell start). */
export function safeCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function csvCell(v: unknown): string {
  const s = safeCell(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const FIELD_HEADER = ["Document", "Category", "Label", "Value", "Origin", "Verification", "Source ref", "Source", "Quote", "Confidence", "Note"];

function fieldRows(r: ReportData): string[][] {
  return r.documents.flatMap((d) =>
    d.fields.map((f) => [d.name, f.category, f.label, f.value, f.origin, f.verification, f.sourceRef ?? "", f.sourceLabel ?? "", f.quote ?? "", f.confidence.toFixed(2), f.note ?? ""].map(safeCell)),
  );
}

export function renderMarkdown(r: ReportData): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const out: string[] = [`# TAXXY report`, ``, `Generated ${r.generatedAt}`, ``, `> ${r.disclaimer}`, ``];
  for (const d of r.documents) {
    out.push(`## ${d.name}`, ``);
    out.push(`**Type:** ${d.docType ?? "—"}  `);
    out.push(`**Result:** ${d.resultSource === "precomputed" ? "Precomputed (synthetic demo)" : `Live analysis${d.provider ? ` by ${d.provider}${d.model ? ` (${d.model})` : ""}` : ""}`}`, ``);
    if (d.summary) out.push(d.summary, ``);
    out.push(`| Label | Value | Origin | Verification | Source |`, `|---|---|---|---|---|`);
    for (const f of d.fields) out.push(`| ${esc(f.label)} | ${esc(f.value)} | ${f.origin} | ${esc(f.verification)} | ${esc(f.sourceRef ? `${f.sourceRef} ${f.sourceLabel ?? ""}` : "—")} |`);
    if (d.notFound.length) {
      out.push(``, `**Not found in the document:**`);
      for (const g of d.notFound) out.push(`- ${g.item} — ${g.reason}`);
    }
    out.push(``);
  }
  if (r.chat.length) {
    out.push(`## Questions and answers`, ``);
    for (const m of r.chat) out.push(`**${m.role === "user" ? "You" : `TAXXY${m.resultSource === "precomputed" ? " (precomputed)" : ""}`}:** ${m.content}`, ``);
  }
  if (r.web.length) {
    out.push(`## From the web (not from your documents)`, ``);
    for (const w of r.web) {
      out.push(`### ${w.kind === "news" ? "News" : "Web"}: ${w.topic} (${w.provider})`, ``);
      for (const x of w.results) out.push(`- [${x.title.replace(/[[\]]/g, "")}](${x.url})${x.date ? ` — ${x.date}` : ""}`);
      out.push(``);
    }
  }
  return out.join("\n");
}

/** Pure renderer shared by the server and the in-browser edition. */
export function renderReport(r: ReportData, format: string): { body: Uint8Array | string; type: string; ext: string } {
  if (r.documents.length === 0) throw new HttpError(409, "nothing_to_export", "There is no finished breakdown to export yet.");
  if (format === "json") return { body: JSON.stringify(r, null, 2), type: "application/json", ext: "json" };
  if (format === "md") return { body: renderMarkdown(r), type: "text/markdown; charset=utf-8", ext: "md" };
  if (format === "csv") {
    const rows = [FIELD_HEADER, ...fieldRows(r)];
    return { body: "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n", type: "text/csv; charset=utf-8", ext: "csv" };
  }
  if (format === "xlsx") {
    const sheets = [
      { name: "Fields", rows: [FIELD_HEADER, ...fieldRows(r)] },
      { name: "Not found", rows: [["Document", "Item", "Reason"], ...r.documents.flatMap((d) => d.notFound.map((g) => [d.name, g.item, g.reason].map(safeCell)))] },
      { name: "Chat", rows: [["Role", "Message", "Citations", "Result"], ...r.chat.map((m) => [m.role, m.content, m.citations.join(" "), m.resultSource].map(safeCell))] },
      { name: "Web", rows: [["Topic", "Kind", "Provider", "Title", "URL", "Date"], ...r.web.flatMap((w) => w.results.map((x) => [w.topic, w.kind, w.provider, x.title, x.url, x.date ?? ""].map(safeCell)))] },
      { name: "About", rows: [["Generated", r.generatedAt], ["Notice", r.disclaimer]] },
    ];
    return { body: buildXlsx(sheets, writeZipStore), type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" };
  }
  throw new HttpError(400, "bad_format", "Unknown export format.");
}

export async function buildExport(deps: Deps, sessionId: string, format: string): Promise<{ body: Uint8Array | string; type: string; ext: string }> {
  return renderReport(await collectReport(deps, sessionId), format);
}
