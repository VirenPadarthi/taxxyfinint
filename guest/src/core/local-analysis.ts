// Breakdown and Q&A without any AI service.
//
// Everything here reads values directly from the text TAXXY parsed (or recognised by OCR) and
// quotes the exact line it came from. Nothing is estimated, summed or filled in: a figure that
// isn't in the text is simply not listed. OCR lines carry a confidence; low-confidence values are
// marked so the person checks them against the page.

import type { RawAnalysis } from "./providers/types.ts";
import type { AnalysisField } from "./types.ts";

export interface LocalSource {
  ref: string;
  label: string;
  text: string;
  origin: "parsed" | "ocr" | "model_transcription";
  /** OCR only: confidence 0–100 for each line of `text` (same order as text.split("\n")). */
  lineConfidence?: number[];
}

/** Confidence (0–100) below which an OCR reading is flagged for checking. */
export const OCR_LOW_CONFIDENCE = 80;

const AMOUNT = /(?<![\w.])(?:[$€£¥]\s?)?[-−‑]?\(?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?\)?(?![\w])/g;
const DATE = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2},? \d{4})\b/g;

/** A money-like value: has a currency sign, decimals or thousands separators (so "40 bags" or "#5521" are not amounts). */
function isAmount(token: string): boolean {
  return /[$€£¥]/.test(token) || /\d\.\d{1,2}\)?$/.test(token) || /\d,\d{3}/.test(token);
}

function category(label: string): string {
  const l = label.toLowerCase();
  if (/\b(sub)?total|balance|amount due|net income|net\b|due\b/.test(l)) return "totals";
  if (/\btax|vat|gst\b/.test(l)) return "taxes";
  if (/revenue|income|deposit|payroll in|sales\b/.test(l)) return "income";
  if (/rent|expense|fee|withdrawal|supplies|travel|meals|utilities/.test(l)) return "expenses";
  return "amounts";
}

function cleanLabel(s: string): string {
  return s
    .replace(/[:=\-–—|]+\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 80);
}

function lineConf(src: LocalSource, i: number): number {
  return src.origin === "ocr" ? (src.lineConfidence?.[i] ?? 0) : 100;
}

function field(src: LocalSource, i: number, label: string, value: string, quote: string, cat: string): AnalysisField {
  const conf = lineConf(src, i);
  const low = src.origin === "ocr" && conf < OCR_LOW_CONFIDENCE;
  return {
    category: cat,
    label,
    value,
    origin: "document",
    confidence: Math.round(conf) / 100,
    source_ref: src.ref,
    quote,
    note: low ? `Read by OCR with low confidence (${Math.round(conf)}%). Check the source before relying on it.` : src.origin === "ocr" ? `Read by OCR (${Math.round(conf)}% confidence).` : null,
  };
}

/** "Row 3: A3=Rent | B3=-1850.00" (XLSX) or "Row 3: Description=Rent | Amount=-1850.00" (CSV). */
function tableRow(line: string): { row: string; cells: [string, string][] } | null {
  const m = /^Row (\d+): (.*)$/.exec(line);
  if (!m) return null;
  const cells = (m[2] ?? "")
    .split(" | ")
    .map((c) => {
      const i = c.indexOf("=");
      return i < 0 ? null : ([c.slice(0, i), c.slice(i + 1).replace(/ \(formula result\)$/, "")] as [string, string]);
    })
    .filter((c): c is [string, string] => c !== null);
  return { row: m[1] ?? "", cells };
}

const isDate = (v: string) => new RegExp(DATE.source).test(v);

export function guessDocType(text: string, kind: string): string {
  const t = text.toLowerCase();
  if (/profit and loss|p&l|income statement/.test(t)) return "Profit and loss";
  if (/bank statement|account statement|statement period|opening balance/.test(t)) return "Account statement";
  if (/invoice/.test(t)) return "Invoice";
  if (/receipt|subtotal.*\btotal|\btotal\b.*\btax\b/s.test(t) && kind === "image") return "Receipt";
  if (/expense report/.test(t)) return "Expense report";
  if (kind === "xlsx") return "Spreadsheet";
  if (kind === "csv") return "Table (CSV)";
  return "Document";
}

export function localAnalysis(sources: LocalSource[], kind: string): RawAnalysis {
  const fields: AnalysisField[] = [];
  const seen = new Set<string>();
  let dates = 0;
  const push = (f: AnalysisField) => {
    const key = `${f.source_ref}|${f.label}|${f.value}`;
    if (seen.has(key) || fields.length >= 80) return;
    seen.add(key);
    fields.push(f);
  };

  for (const src of sources) {
    const lines = src.text.split("\n");
    lines.forEach((raw, i) => {
      const line = raw.trim();
      if (!line) return;
      const row = tableRow(line);
      if (row) {
        // Label = first cell that isn't a number or a date; each amount-like cell becomes a figure.
        const labelCell = row.cells.find(([, v]) => v && !/^[-−‑$€£(]?[\d,.]+\)?%?$/.test(v) && !isDate(v));
        // Group table values by where they are (sheet, or the CSV column), not by guessing what they mean.
        const sheet = /^Sheet "([^"]+)"/.exec(src.label)?.[1];
        const label = labelCell?.[1] ?? `Row ${row.row}`;
        for (const [col, v] of row.cells) {
          if (!v || !/^[-−‑$€£(]?[\d,]*\.?\d+\)?$/.test(v) || (/^\d+$/.test(v) && v.length < 3)) continue;
          if (/^(19|20)\d\d$/.test(v)) continue;
          const isCellRef = /^[A-Z]{1,3}\d+$/.test(col);
          const name = isCellRef ? label : `${label} (${col})`;
          push(field(src, i, cleanLabel(name), v, line, sheet ? `Sheet: ${sheet}` : isCellRef ? "values" : `Column: ${col}`));
        }
        return;
      }
      for (const m of line.matchAll(DATE)) {
        const label = cleanLabel(line.slice(0, m.index).replace(/[^A-Za-z ]+$/, "")) || "Date";
        if (dates++ < 12) push({ ...field(src, i, label, m[0], line, "dates") });
      }
      const amounts = [...line.matchAll(AMOUNT)].filter((m) => isAmount(m[0]) && !isDate(line.slice(Math.max(0, (m.index ?? 0) - 6), (m.index ?? 0) + m[0].length + 6)));
      for (const m of amounts) {
        const before = line.slice(0, m.index).replace(/\s+$/, "");
        const label = cleanLabel(before.replace(/[\d$€£,.]+\s*$/, ""));
        if (!/[A-Za-z]{2}/.test(label)) continue;
        push(field(src, i, label, m[0].trim(), line, category(label)));
      }
    });
  }

  const all = sources.map((s) => s.text).join("\n");
  const ocrPages = sources.filter((s) => s.origin === "ocr").length;
  const lowConf = fields.filter((f) => /low confidence/.test(f.note ?? "")).length;
  const docType = guessDocType(all, kind);
  const parts = [
    `${docType}. TAXXY read ${sources.length} ${sources.length === 1 ? "section" : "sections"} of text${ocrPages ? ` (${ocrPages} by OCR)` : ""} and found ${fields.filter((f) => f.category !== "dates").length} amounts and ${fields.filter((f) => f.category === "dates").length} dates.`,
    "Values are copied from the file exactly as written; nothing is estimated or added up.",
    lowConf ? `${lowConf} OCR reading${lowConf === 1 ? " is" : "s are"} low-confidence and marked for checking.` : "",
  ];
  const not_found: { item: string; reason: string }[] = [];
  if (!all.trim()) not_found.push({ item: "Readable text", reason: "No text could be read from this file, even with OCR. Try a sharper scan or photo." });
  else if (!fields.some((f) => f.category !== "dates")) not_found.push({ item: "Amounts", reason: "No money amounts were found in the readable text." });
  return { doc_type: docType, summary: parts.filter(Boolean).join(" "), fields, not_found, transcription: [] };
}

// ------------------------------------------------------------------ Q&A without AI

const STOP = new Set(
  "a an the of to in on for and or is are was were be what whats what's how much many does do did my this that these those it its there their with from by at as which who when where why show me tell find give please about any can you i we our".split(
    " ",
  ),
);

function words(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9][a-z0-9.,$-]*/g) ?? []).map((w) => w.replace(/[.,]+$/, "")).filter((w) => w.length > 1 && !STOP.has(w));
}

/**
 * Answers a question by finding the lines in the document that best match it, quoted with their
 * source. It never composes an answer the document doesn't contain.
 */
export function localAnswer(question: string, sources: (LocalSource & { document_name?: string })[]): { content: string; citations: string[] } {
  const q = words(question);
  const wantsAmount = /how much|total|amount|balance|cost|price|paid|owe|due|tax|fee|sum/i.test(question);
  const scored: { score: number; ref: string; where: string; line: string; low: boolean }[] = [];
  for (const src of sources) {
    src.text.split("\n").forEach((raw, i) => {
      const line = raw.trim();
      if (!line) return;
      const lw = words(line);
      let score = 0;
      for (const t of q) if (lw.some((w) => w === t || (t.length >= 5 && w.startsWith(t.slice(0, 5))) || (w.length >= 5 && t.startsWith(w.slice(0, 5))))) score += 1;
      if (score === 0) return;
      if (wantsAmount && [...line.matchAll(AMOUNT)].some((m) => isAmount(m[0]))) score += 0.5;
      const row = /^Row (\d+):/.exec(line)?.[1];
      const where = `${src.document_name ? `${src.document_name}, ` : ""}${src.label}${row && !src.label.includes(`row ${row}`) ? `, row ${row}` : ""}`;
      scored.push({ score, ref: src.ref, where, line: line.replace(/^Row \d+: /, ""), low: src.origin === "ocr" && (src.lineConfidence?.[i] ?? 0) < OCR_LOW_CONFIDENCE });
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]?.score ?? 0;
  const top = scored.filter((s) => s.score >= Math.max(1, best * 0.6)).slice(0, 4);
  if (!top.length) {
    return {
      content: "I couldn't find that in your document's text. Try other words, or open the source text to look yourself. (Answers here come from searching the document, not from an AI.)",
      citations: [],
    };
  }
  const lines = top.map((t) => `- **${t.where}:** “${t.line}”${t.low ? " *(read by OCR with low confidence — check the page)*" : ""} [${t.ref}]`);
  return {
    content: ["Here's what your document says (found by searching its text, not by AI):", "", ...lines].join("\n"),
    citations: [...new Set(top.map((t) => t.ref))],
  };
}
