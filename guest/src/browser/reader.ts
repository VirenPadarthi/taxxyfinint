// Reads PDFs and images in the browser: the PDF text layer via pdf.js, and OCR (Tesseract) for
// pages and photos without one. Nothing leaves the browser: pdf.js, Tesseract's engine and its
// English language data are served from this site (vendor/), not from a CDN.

import type { DocKind, SourceSegment } from "../core/files.ts";
import { HttpError } from "../core/types.ts";
import type { Extractor } from "./engine.ts";

/** Pages with fewer readable characters than this are treated as scanned and sent to OCR. */
const MIN_TEXT_CHARS = 25;
/** Most scanned pages OCR'd for one document (each takes a few seconds in the browser). */
export const MAX_OCR_PAGES = 15;
/** Target width in pixels for OCR renders (about 250 dpi for a letter page). */
const OCR_WIDTH = 2100;

const vendor = (p: string) => new URL(`vendor/${p}`, document.baseURI).href;

// ------------------------------------------------------------------ minimal types for the libraries

interface PdfTextItem {
  str: string;
  transform: number[];
  hasEOL?: boolean;
}
interface PdfPage {
  getViewport(o: { scale: number }): { width: number; height: number };
  getTextContent(): Promise<{ items: (PdfTextItem | { type: string })[] }>;
  render(o: { canvasContext: CanvasRenderingContext2D; viewport: unknown; canvas: HTMLCanvasElement }): { promise: Promise<void> };
  cleanup(): void;
}
interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
}
interface PdfJs {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(o: Record<string, unknown>): { promise: Promise<PdfDoc>; destroy(): Promise<void> };
}
interface OcrLine {
  text: string;
  confidence: number;
}
interface OcrResult {
  data: { text: string; confidence: number; blocks?: { paragraphs: { lines: OcrLine[] }[] }[] | null };
}
interface OcrWorker {
  recognize(img: HTMLCanvasElement, opts?: Record<string, unknown>, output?: Record<string, boolean>): Promise<OcrResult>;
  terminate(): Promise<void>;
}
interface TesseractGlobal {
  createWorker(lang: string, oem: number, opts: Record<string, unknown>): Promise<OcrWorker>;
}

// ------------------------------------------------------------------ loading

let pdfjsPromise: Promise<PdfJs> | null = null;
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= (import(/* @vite-ignore */ vendor("pdfjs/pdf.min.mjs")) as Promise<PdfJs>).then((m) => {
    m.GlobalWorkerOptions.workerSrc = vendor("pdfjs/pdf.worker.min.mjs");
    return m;
  });
  return pdfjsPromise.catch(() => {
    pdfjsPromise = null;
    throw new HttpError(503, "reader_unavailable", "TAXXY's PDF reader didn't load. Check your connection and reload the page.");
  });
}

let ocrProgress: (p: number) => void = () => {};
let workerPromise: Promise<OcrWorker> | null = null;
function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`failed to load ${src}`));
    document.head.append(s);
  });
}
async function ocrWorker(): Promise<OcrWorker> {
  workerPromise ??= (async () => {
    if (!(window as unknown as { Tesseract?: TesseractGlobal }).Tesseract) await loadScript(vendor("tesseract/tesseract.min.js"));
    const T = (window as unknown as { Tesseract: TesseractGlobal }).Tesseract;
    return T.createWorker("eng", 1, {
      workerPath: vendor("tesseract/worker.min.js"),
      corePath: vendor("tesseract-core/"),
      langPath: vendor("lang/"),
      gzip: true,
      cacheMethod: "none", // don't keep language data or anything else in browser storage
      logger: (m: { status: string; progress: number }) => {
        if (m.status === "recognizing text") ocrProgress(m.progress);
      },
    });
  })();
  try {
    return await workerPromise;
  } catch {
    workerPromise = null;
    throw new HttpError(503, "ocr_unavailable", "TAXXY's text recognition (OCR) didn't load in this browser. Text PDFs, spreadsheets and CSVs still work; try a recent Chrome, Edge, Firefox or Safari for scans and photos.");
  }
}

/** Frees the OCR engine (called when the session ends). */
export async function stopReader(): Promise<void> {
  const w = workerPromise;
  workerPromise = null;
  if (w) await (await w.catch(() => null))?.terminate().catch(() => {});
}

// ------------------------------------------------------------------ OCR

async function ocrCanvas(canvas: HTMLCanvasElement, onProgress: (p: number) => void): Promise<{ text: string; lineConfidence: number[]; confidence: number }> {
  const worker = await ocrWorker();
  ocrProgress = onProgress;
  const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
  ocrProgress = () => {};
  const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
  const kept = (lines.length ? lines : data.text.split("\n").map((text) => ({ text, confidence: data.confidence })))
    .map((l) => ({ text: l.text.replace(/\s+/g, " ").trim(), confidence: Math.round(l.confidence) }))
    .filter((l) => l.text.length > 0);
  return { text: kept.map((l) => l.text).join("\n"), lineConfidence: kept.map((l) => l.confidence), confidence: Math.round(data.confidence) };
}

const readable = (t: string) => t.replace(/[^\p{L}\p{N}]/gu, "").length;

// ------------------------------------------------------------------ PDF

/** Groups pdf.js text items into lines (top to bottom, left to right). */
export function linesFromItems(items: PdfTextItem[]): string {
  const rows: { y: number; parts: { x: number; s: string }[] }[] = [];
  for (const it of items) {
    if (!it.str || !it.transform) continue;
    const x = it.transform[4] ?? 0;
    const y = it.transform[5] ?? 0;
    const h = Math.abs(it.transform[3] ?? 10) || 10;
    let row = rows.find((r) => Math.abs(r.y - y) < h * 0.5);
    if (!row) rows.push((row = { y, parts: [] }));
    row.parts.push({ x, s: it.str });
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map((r) =>
      r.parts
        .sort((a, b) => a.x - b.x)
        .map((p) => p.s)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean)
    .join("\n");
}

async function readPdf(bytes: Uint8Array, progress: (m: string) => void, signal: AbortSignal) {
  const pdfjs = await loadPdfJs();
  let doc: PdfDoc;
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    isEvalSupported: false,
    enableXfa: false,
    cMapUrl: vendor("pdfjs/cmaps/"),
    cMapPacked: true,
    standardFontDataUrl: vendor("pdfjs/standard_fonts/"),
    verbosity: 0,
  });
  try {
    doc = await task.promise;
  } catch (e) {
    void task.destroy().catch(() => {});
    const name = (e as { name?: string }).name ?? "";
    if (name === "PasswordException") throw new HttpError(422, "encrypted_file", "This PDF is password-protected. Remove the password (for example, print it to a new PDF) and try again.");
    throw new HttpError(422, "corrupt_file", "This PDF is damaged or not a valid PDF, so TAXXY can't read it. Try exporting or printing it to a new PDF.");
  }
  try {
    const pages: { n: number; text: string; page: PdfPage }[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      if (signal.aborted) throw signal.reason;
      progress(`Reading page ${n} of ${doc.numPages}…`);
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      pages.push({ n, text: linesFromItems(tc.items.filter((i): i is PdfTextItem => "str" in i)), page });
    }
    const scanned = pages.filter((p) => readable(p.text) < MIN_TEXT_CHARS);
    if (scanned.length > MAX_OCR_PAGES) {
      throw new HttpError(422, "too_many_scanned_pages", `This PDF has ${scanned.length} scanned pages. TAXXY can read up to ${MAX_OCR_PAGES} scanned pages per document in your browser. Split it into smaller PDFs and try again.`);
    }
    const segments: SourceSegment[] = [];
    let done = 0;
    for (const p of pages) {
      if (signal.aborted) throw signal.reason;
      if (readable(p.text) >= MIN_TEXT_CHARS) {
        segments.push({ label: `Page ${p.n}`, text: p.text, origin: "parsed" });
        continue;
      }
      const label = `Scanned page ${++done} of ${scanned.length} (PDF page ${p.n})`;
      progress(`OCR: ${label}…`);
      const base = p.page.getViewport({ scale: 1 });
      const viewport = p.page.getViewport({ scale: Math.min(4, Math.max(1.5, OCR_WIDTH / base.width)) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new HttpError(503, "ocr_unavailable", "This browser couldn't prepare the page for OCR.");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await p.page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const r = await ocrCanvas(canvas, (x) => progress(`OCR: ${label} · ${Math.round(x * 100)}%`));
      canvas.width = canvas.height = 0;
      if (readable(r.text) > 0) segments.push({ label: `Page ${p.n} (read by OCR)`, text: r.text, origin: "ocr", lineConfidence: r.lineConfidence });
    }
    if (!segments.length) {
      throw new HttpError(422, "unreadable", "TAXXY couldn't read any text in this PDF, even with OCR. It may be blank, very blurry or too small. Try a sharper scan (300 dpi) or a clearer photo.");
    }
    return { segments, pageCount: doc.numPages };
  } finally {
    await task.destroy().catch(() => {});
  }
}

// ------------------------------------------------------------------ images

async function readImage(bytes: Uint8Array, progress: (m: string) => void) {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([bytes.slice()]), { imageOrientation: "from-image" });
  } catch {
    throw new HttpError(422, "corrupt_file", "This image is damaged or in a format the browser can't open. Try saving it as PNG or JPEG.");
  }
  if (bmp.width < 200 || bmp.height < 100) {
    bmp.close();
    throw new HttpError(422, "image_too_small", "This image is too small to read. Use a photo or scan at least 1000 pixels wide.");
  }
  // Upscale small photos and cap huge ones; Tesseract reads best around 2000 px wide.
  const scale = Math.min(3, Math.max(1, 1600 / bmp.width), 4000 / bmp.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new HttpError(503, "ocr_unavailable", "This browser couldn't prepare the image for OCR.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  progress("OCR: reading the image…");
  const r = await ocrCanvas(canvas, (x) => progress(`OCR: reading the image · ${Math.round(x * 100)}%`));
  canvas.width = canvas.height = 0;
  if (readable(r.text) < 3) {
    throw new HttpError(422, "unreadable", "TAXXY couldn't read any text in this image. It may be blank, blurry, too dark or at an angle. Try a sharper, well-lit photo taken straight on.");
  }
  return { segments: [{ label: "Image (read by OCR)", text: r.text, origin: "ocr" as const, lineConfidence: r.lineConfidence }] };
}

export const browserExtractor: Extractor = async (kind: DocKind, bytes, progress, signal) => {
  if (kind === "pdf") return readPdf(bytes, progress, signal);
  if (kind === "image") return readImage(bytes, progress);
  return null;
};
