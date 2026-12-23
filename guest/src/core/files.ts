// Upload allowlist, content sniffing, and source-segment extraction.

import type { Config } from "./config.ts";
import { HttpError } from "./types.ts";
import { parseXlsx, type Workbook } from "./xlsx.ts";
import { extractPdfText, inspectPdf } from "./pdf.ts";

export type DocKind = "pdf" | "image" | "text" | "csv" | "xlsx";

export interface Detected {
  kind: DocKind;
  mime: string;
  pageCount?: number;
  sheetCount?: number;
  width?: number;
  height?: number;
}

export interface SourceSegment {
  label: string;
  text: string;
  /** "parsed": read from the file's own text. "ocr": recognised from a page image. */
  origin: "parsed" | "ocr";
  /** OCR only: confidence 0–100 per line of `text`. */
  lineConfidence?: number[];
}

export const SUPPORTED_SUMMARY = [
  { label: "PDF", ext: ".pdf", note: "Text PDFs and scans. Analysed by the document provider; no scripts, attachments or encryption." },
  { label: "Images", ext: ".png, .jpg, .jpeg, .webp", note: "Photos or scans of receipts and statements. Read (OCR) by the document provider." },
  { label: "Excel", ext: ".xlsx", note: "Modern workbooks, multiple sheets. No macros (.xlsm), no legacy .xls." },
  { label: "CSV", ext: ".csv", note: "Comma-separated, UTF-8." },
  { label: "Text", ext: ".txt", note: "UTF-8 plain text." },
];

const reject = (code: string, msg: string, status = 415) => new HttpError(status, code, msg);

function startsWith(b: Uint8Array, sig: number[], at = 0) {
  return sig.every((v, i) => b[at + i] === v);
}

function imageSize(b: Uint8Array, kind: "png" | "jpeg" | "webp"): { w: number; h: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (kind === "png") {
    if (b.length < 24) return null;
    return { w: dv.getUint32(16), h: dv.getUint32(20) };
  }
  if (kind === "webp") {
    if (b.length < 30) return null;
    const chunk = String.fromCharCode(...b.subarray(12, 16));
    if (chunk === "VP8X") return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (chunk === "VP8 ") return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
    if (chunk === "VP8L") {
      const bits = dv.getUint32(21, true);
      return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  // JPEG: walk markers to the first SOFn.
  let p = 2;
  while (p + 9 < b.length) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1];
    const len = dv.getUint16(p + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { h: dv.getUint16(p + 5), w: dv.getUint16(p + 7) };
    }
    p += 2 + len;
  }
  return null;
}

function decodeUtf8Strict(bytes: Uint8Array): string {
  try {
    const s = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
  } catch {
    throw reject("not_utf8", "Text and CSV files must be UTF-8 encoded.", 422);
  }
}

/**
 * Identify the real format from the bytes. The browser-supplied MIME type is
 * ignored; the extension must agree with the detected format.
 */
export async function detectAndValidate(name: string, bytes: Uint8Array, cfg: Config): Promise<Detected> {
  if (bytes.length === 0) throw reject("empty_file", "The file is empty.", 422);
  if (bytes.length > cfg.maxFileBytes) throw reject("too_large", "That file is larger than TAXXY accepts.", 413);
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "").toLowerCase();

  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    if (ext !== "pdf") throw reject("extension_mismatch", "The file's contents don't match its extension.");
    const { pageCount } = await inspectPdf(bytes, cfg.maxPdfPages);
    return { kind: "pdf", mime: "application/pdf", pageCount };
  }
  const png = startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpeg = startsWith(bytes, [0xff, 0xd8, 0xff]);
  const webp = startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8);
  if (png || jpeg || webp) {
    const kind = png ? "png" : jpeg ? "jpeg" : "webp";
    const okExt = png ? ["png"] : jpeg ? ["jpg", "jpeg"] : ["webp"];
    if (!okExt.includes(ext)) throw reject("extension_mismatch", "The file's contents don't match its extension.");
    const size = imageSize(bytes, kind);
    if (!size || size.w === 0 || size.h === 0) throw reject("corrupt_file", "The image appears to be damaged.", 422);
    if (size.w * size.h > cfg.maxImagePixels) throw reject("image_too_large", "The image dimensions are too large.", 422);
    return { kind: "image", mime: `image/${kind}`, width: size.w, height: size.h };
  }
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    if (ext === "xlsm" || ext === "xltm") {
      throw reject("macro_content", "Workbooks with macros are not accepted. Save as a plain .xlsx and try again.");
    }
    if (ext !== "xlsx") throw reject("unsupported_type", "ZIP-based files other than .xlsx workbooks are not supported.");
    const wb = await parseXlsx(bytes, xlsxLimits(cfg));
    return { kind: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sheetCount: wb.sheets.length };
  }
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    throw reject("legacy_office", "Legacy Office files (.xls, .doc) and encrypted workbooks are not supported. Save as .xlsx or PDF.");
  }
  if (ext === "csv" || ext === "txt") {
    if (bytes.subarray(0, 8192).includes(0)) throw reject("binary_text", "This file contains binary data, not text.", 422);
    const text = decodeUtf8Strict(bytes);
    if (text.length > cfg.maxTextChars) throw reject("too_long", "The text file is too long.", 422);
    if (ext === "csv") {
      const rows = parseCsv(text, cfg.maxCsvRows + 1);
      if (rows.length > cfg.maxCsvRows) throw reject("too_many_rows", `The CSV has more than ${cfg.maxCsvRows} rows.`, 422);
      return { kind: "csv", mime: "text/csv" };
    }
    return { kind: "text", mime: "text/plain" };
  }
  const named: Record<string, string> = { pdf: "PDF", png: "PNG image", jpg: "JPEG image", jpeg: "JPEG image", webp: "WebP image", xlsx: "Excel workbook" };
  if (named[ext]) {
    throw reject("unsupported_type", `This file is named .${ext} but isn't a valid ${named[ext]}. It may be damaged, or a different kind of file renamed. Open it on your device and save or export it again.`);
  }
  if (["doc", "docx", "xls", "xlsm", "heic", "heif", "tif", "tiff", "zip", "pages", "numbers"].includes(ext)) {
    throw reject("unsupported_type", `.${ext} files aren't supported. Save or export it as PDF, XLSX, CSV, PNG or JPEG and try again.`);
  }
  throw reject(
    "unsupported_type",
    "Unsupported file type. TAXXY accepts PDF, PNG, JPEG, WebP, XLSX, CSV and TXT.",
  );
}

export function xlsxLimits(cfg: Config) {
  return {
    maxEntries: cfg.maxZipEntries,
    maxTotalUncompressed: cfg.maxUnzippedBytes,
    maxRatio: cfg.maxCompressionRatio,
    maxPartBytes: Math.min(cfg.maxUnzippedBytes, 30 * 1024 * 1024),
    maxSheets: cfg.maxSheets,
    maxRowsPerSheet: cfg.maxRowsPerSheet,
    maxCells: cfg.maxCells,
  };
}

/** RFC 4180 CSV parser (quoted fields, embedded commas/newlines, doubled quotes). */
export function parseCsv(text: string, maxRows = Infinity): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === "") q = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
      if (rows.length >= maxRows) return rows;
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    if (row.some((x) => x !== "")) rows.push(row);
  }
  return rows;
}

const ROWS_PER_SEGMENT = 50;
const CHARS_PER_TEXT_SEGMENT = 3500;

/** Split parsed content into citeable segments with human-readable labels. */
export async function extractSegments(kind: DocKind, bytes: Uint8Array, cfg: Config): Promise<{ segments: SourceSegment[]; pageCount?: number; sheetCount?: number }> {
  if (kind === "xlsx") {
    const wb: Workbook = await parseXlsx(bytes, xlsxLimits(cfg));
    const segments: SourceSegment[] = [];
    for (const sheet of wb.sheets) {
      for (let i = 0; i < sheet.rows.length; i += ROWS_PER_SEGMENT) {
        const chunk = sheet.rows.slice(i, i + ROWS_PER_SEGMENT);
        const first = chunk[0].r;
        const last = chunk[chunk.length - 1].r;
        const text = chunk
          .map((row) => `Row ${row.r}: ${row.cells.map((c) => `${c.ref}=${c.value}${c.formula ? " (formula result)" : ""}`).join(" | ")}`)
          .join("\n");
        segments.push({ label: `Sheet "${sheet.name}", rows ${first}–${last}`, text, origin: "parsed" });
      }
      if (sheet.rows.length === 0) segments.push({ label: `Sheet "${sheet.name}" (empty)`, text: "(no values)", origin: "parsed" });
    }
    return { segments, sheetCount: wb.sheets.length };
  }
  if (kind === "csv") {
    const rows = parseCsv(decodeUtf8Strict(bytes), cfg.maxCsvRows);
    const header = rows[0] ?? [];
    const segments: SourceSegment[] = [];
    for (let i = 1; i < Math.max(rows.length, 2); i += ROWS_PER_SEGMENT) {
      const chunk = rows.slice(i, i + ROWS_PER_SEGMENT);
      const text = [
        `Header: ${header.join(" | ")}`,
        ...chunk.map((r, j) => `Row ${i + j + 1}: ${r.map((v, k) => `${header[k] ?? `col${k + 1}`}=${v}`).join(" | ")}`),
      ].join("\n");
      segments.push({ label: `CSV rows ${i + 1}–${i + chunk.length}`, text, origin: "parsed" });
    }
    return { segments };
  }
  if (kind === "text") {
    const text = decodeUtf8Strict(bytes);
    const segments: SourceSegment[] = [];
    const lines = text.split(/\r?\n/);
    let buf: string[] = [];
    let start = 1;
    let size = 0;
    lines.forEach((ln, idx) => {
      buf.push(ln);
      size += ln.length + 1;
      if (size >= CHARS_PER_TEXT_SEGMENT || idx === lines.length - 1) {
        segments.push({ label: `Lines ${start}–${idx + 1}`, text: buf.join("\n"), origin: "parsed" });
        buf = [];
        start = idx + 2;
        size = 0;
      }
    });
    return { segments };
  }
  if (kind === "pdf") {
    const info = await extractPdfText(bytes, cfg.maxPdfPages);
    if (!info.usableText) return { segments: [], pageCount: info.pageCount };
    if (info.pages) {
      return {
        pageCount: info.pageCount,
        segments: info.pages.map((t, i) => ({ label: `Page ${i + 1}`, text: t || "(no text on this page)", origin: "parsed" as const })),
      };
    }
    return { pageCount: info.pageCount, segments: [{ label: "Document text (page order unknown)", text: info.text, origin: "parsed" }] };
  }
  return { segments: [] }; // images: text comes from the provider's transcription
}
