// Everything the workspace UI needs from the engine, wired for the static GitHub Pages site:
// no keys, no server, PDFs and images read in the browser.
import { Workspace, LIMITS } from "../browser/engine.ts";
import { toFriendly } from "../browser/errors.ts";
import { builtinSamples } from "../core/samples.ts";
import { browserExtractor, stopReader, MAX_OCR_PAGES } from "../browser/reader.ts";

export { LIMITS, toFriendly, stopReader, MAX_OCR_PAGES };
export type { Workspace, DocState, FieldView, ChatMsg, Source } from "../browser/engine.ts";
export type { Verification } from "../core/verify.ts";
export type { NewsAnswer, NewsArticle } from "../browser/news.ts";

/** Synthetic example files (guest/test/fixtures). Loading one runs the exact same path as an upload. */
export const EXAMPLE_FILES = [
  { file: "text-invoice.pdf", title: "Invoice PDF (text)", note: "2 pages with selectable text" },
  { file: "scanned-statement.pdf", title: "Scanned statement PDF", note: "2 image-only pages, read by OCR" },
  { file: "mixed-report.pdf", title: "Mixed PDF", note: "1 text page + 1 scanned page" },
  { file: "receipt.png", title: "Receipt photo", note: "Image, read by OCR" },
  { file: "bank-export.csv", title: "Bank export CSV", note: "4 rows" },
  { file: "pnl-workbook.xlsx", title: "P&L workbook", note: "3 sheets" },
] as const;

export function sampleList() {
  return builtinSamples()
    .list()
    .map((s) => ({ id: s.id, name: s.name, description: s.description }));
}

export function createWorkspace(): Workspace {
  return new Workspace({ fetch: (i, init) => fetch(i, init), samples: builtinSamples(), now: Date.now, extract: browserExtractor });
}

export async function loadExample(ws: Workspace, file: string) {
  const res = await fetch(new URL(`examples/${file}`, document.baseURI).href, { cache: "no-store" });
  if (!res.ok) throw new Error(`example ${file} ${res.status}`);
  return ws.addFile(file, new Uint8Array(await res.arrayBuffer()));
}
