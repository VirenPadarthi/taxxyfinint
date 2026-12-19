// Deterministic, network-free provider used ONLY for local development and
// automated tests (requires DOC_PROVIDER=fixture and ALLOW_FIXTURE_PROVIDER=1).
// It reads the parsed source segments with simple heuristics so the full
// upload → job → citation → chat pipeline can be exercised without API keys.

import type { AnalysisField } from "../types.ts";
import type { DocumentProvider, RawAnalysis, SearchProviderImpl } from "./types.ts";

const MONEY = /(?:[$€£]\s?)?-?\(?\d{1,3}(?:,\d{3})*(?:\.\d{2})\)?|(?:[$€£]\s?)\d+(?:\.\d{2})?/;

export function fixtureDocProvider(opts: { delayMs?: number } = {}): DocumentProvider {
  return {
    id: "fixture",
    label: "Local fixture provider",
    model: "fixture-1",
    async analyze(input) {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (input.signal.aborted) throw new Error("aborted");
      const fields: AnalysisField[] = [];
      for (const seg of input.segments) {
        for (const line of seg.text.split("\n")) {
          const m = MONEY.exec(line);
          if (!m || fields.length >= 8) continue;
          const words = line.trim().split(/\s+/).slice(0, 25).join(" ");
          const label = line.slice(0, m.index).replace(/^Row \d+:\s*/, "").replace(/[|:=]+\s*$/, "").trim().slice(-60) || "Amount";
          fields.push({
            category: "totals",
            label,
            value: m[0].trim(),
            origin: "document",
            confidence: 0.6,
            source_ref: seg.ref,
            quote: words,
            formula: null,
            note: "Fixture heuristic",
          });
        }
      }
      if (fields.length >= 2) {
        fields.push({
          category: "totals",
          label: "Sum of first two amounts (fixture)",
          value: String(
            (Number(fields[0].value.replace(/[^0-9.-]/g, "")) + Number(fields[1].value.replace(/[^0-9.-]/g, ""))).toFixed(2),
          ),
          origin: "calculated",
          confidence: 0.5,
          source_ref: null,
          quote: null,
          formula: { op: "sum", inputs: [fields[0].value, fields[1].value] },
          note: null,
        });
      }
      const analysis: RawAnalysis = {
        doc_type: input.kind === "xlsx" ? "Workbook" : input.kind === "csv" ? "Table" : "Document",
        summary: `Fixture analysis of ${input.kind.toUpperCase()} content. Values were picked by a local heuristic, not a model.`,
        fields,
        not_found: input.segments.length ? [] : [{ item: "Text", reason: "The fixture provider cannot read images or scans." }],
        transcription: [],
      };
      return { analysis, usage: { inTokens: 100, outTokens: 50 } };
    },
    async *chat(input) {
      const last = input.history[input.history.length - 1]?.content ?? "";
      const refs = [...input.system.matchAll(/\[([A-Z]\d{1,4})\]/g)].map((m) => m[1]).slice(0, 2);
      const answer = refs.length
        ? `Fixture answer to "${last.slice(0, 80)}": the relevant values are in [${refs[0]}]${refs[1] ? ` and [${refs[1]}]` : ""}. (Generated locally without a model.)`
        : "The document does not show that. (Fixture answer.)";
      for (const word of answer.split(/(?<= )/)) {
        if (input.signal.aborted) return;
        yield { delta: word };
      }
      yield { usage: { inTokens: 200, outTokens: 40 } };
    },
  };
}

export function fixtureSearchProvider(): SearchProviderImpl {
  return {
    id: "fixture",
    label: "Local fixture search",
    async search({ topic, kind }) {
      return {
        results: [
          {
            title: `Fixture ${kind} result for "${topic.slice(0, 60)}"`,
            url: "https://example.com/fixture-result",
            snippet: "Static fixture result used for local testing. No web request was made.",
            date: "2026-12-01",
            source: "example.com",
          },
        ],
        usage: { inTokens: 0, outTokens: 0, requests: 1 },
      };
    },
  };
}
