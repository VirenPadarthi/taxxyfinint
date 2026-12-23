// Server-side provenance checks for every extracted value. The model's claims
// are never shown as fact without saying how (or whether) they were checked.

import type { AnalysisField } from "./types.ts";
import { normalizeForMatch } from "./util.ts";

export type Verification =
  | "found_in_parsed_text" // quote and value found in text TAXXY parsed itself
  | "found_in_transcription" // found only in the provider's own transcription (not independent)
  | "found_in_ocr_text" // found in text TAXXY recognised from the page image (OCR) itself
  | "quote_not_found" // cited quote not present in the cited source
  | "value_not_in_quote" // quote found but the value isn't in it
  | "no_source" // document value without a valid source reference
  | "recomputed_ok" // calculation re-done by the server and matched
  | "recompute_mismatch"
  | "not_recomputable"
  | "interpretation";

export const VERIFICATION_LABELS: Record<Verification, string> = {
  found_in_parsed_text: "Found in document text",
  found_in_transcription: "Matches the provider's transcription (not independently checked)",
  found_in_ocr_text: "Read from the page image by OCR — compare with the page",
  quote_not_found: "Cited text not found in the source — treat with caution",
  value_not_in_quote: "Value not found in the cited text — treat with caution",
  no_source: "No valid source cited — treat with caution",
  recomputed_ok: "Calculation re-checked by TAXXY",
  recompute_mismatch: "Calculation did NOT match when re-checked",
  not_recomputable: "Calculation could not be re-checked",
  interpretation: "Model interpretation, not a value from the document",
};

export function parseAmount(s: string): number | null {
  const t = s.trim();
  const compact = t.replace(/[$€£\s]/g, "");
  const neg = /^\(.*\)$/.test(compact) || compact.startsWith("-") || compact.endsWith("-");
  const digits = t.replace(/[^0-9.]/g, "");
  if (!digits || !/\d/.test(digits) || (digits.match(/\./g) ?? []).length > 1) return null;
  const n = Number(digits);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

function valueAppearsIn(value: string, text: string): boolean {
  const nv = normalizeForMatch(value);
  const nt = normalizeForMatch(text);
  if (nt.includes(nv)) return true;
  // Accept formatting differences for numbers: "$1,234.50" vs "1234.5".
  const a = parseAmount(value);
  if (a === null) return false;
  for (const m of text.matchAll(/-?\(?[$€£]?\s?\d[\d,]*(?:\.\d+)?\)?/g)) {
    const b = parseAmount(m[0]);
    if (b !== null && Math.abs(Math.abs(a) - Math.abs(b)) < 0.005) return true;
  }
  return false;
}

const found = (o: "parsed" | "ocr" | "model_transcription"): Verification =>
  o === "parsed" ? "found_in_parsed_text" : o === "ocr" ? "found_in_ocr_text" : "found_in_transcription";

export function verifyField(
  f: AnalysisField,
  sources: Map<string, { text: string; origin: "parsed" | "ocr" | "model_transcription" }>,
): Verification {
  if (f.origin === "interpretation") return "interpretation";
  if (f.origin === "calculated") {
    if (!f.formula || f.formula.inputs.length === 0) return "not_recomputable";
    const nums = f.formula.inputs.map(parseAmount);
    if (nums.some((n) => n === null)) return "not_recomputable";
    const xs = nums as number[];
    let r: number;
    switch (f.formula.op) {
      case "sum":
        r = xs.reduce((s, x) => s + x, 0);
        break;
      case "difference":
        r = xs.slice(1).reduce((s, x) => s - x, xs[0]);
        break;
      case "product":
        r = xs.reduce((s, x) => s * x, 1);
        break;
      case "ratio":
        if (xs.length !== 2 || xs[1] === 0) return "not_recomputable";
        r = xs[0] / xs[1];
        break;
    }
    const v = parseAmount(f.value.replace(/%$/, ""));
    if (v === null) return "not_recomputable";
    const isPct = /%\s*$/.test(f.value);
    const target = isPct ? r * 100 : r;
    const tol = Math.max(0.01, Math.abs(target) * 0.005);
    return Math.abs(Math.abs(v) - Math.abs(target)) <= tol ? "recomputed_ok" : "recompute_mismatch";
  }
  const src = f.source_ref ? sources.get(f.source_ref) : undefined;
  if (!src) return "no_source";
  if (f.quote && normalizeForMatch(src.text).includes(normalizeForMatch(f.quote))) {
    if (!valueAppearsIn(f.value, f.quote)) return "value_not_in_quote";
    return found(src.origin);
  }
  // No usable quote: fall back to the value appearing in the cited source.
  if (valueAppearsIn(f.value, src.text)) return found(src.origin);
  return f.quote ? "quote_not_found" : "no_source";
}
