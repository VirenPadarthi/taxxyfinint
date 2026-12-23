// PDF inspection and best-effort text-layer extraction.
//
// TAXXY never renders or executes PDFs on the server or in the browser. This
// module (1) rejects encrypted PDFs and PDFs with active content, (2) counts
// pages, and (3) pulls the text layer out of Flate-compressed content streams
// so that citations can be checked against text that did not come from a model.
// Fonts with custom encodings (common in real-world PDFs) produce unreadable
// text; that is detected and the extractor then reports "no usable text layer".

import { inflateBounded } from "./inflate.ts";
import { HttpError } from "./types.ts";

export interface PdfInfo {
  pageCount: number;
  pages: string[] | null; // per-page text when the page tree could be followed
  text: string; // all extracted text in file order
  usableText: boolean;
}

const latin1 = (b: Uint8Array) => {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < b.length; i += chunk) s += String.fromCharCode(...b.subarray(i, i + chunk));
  return s;
};

const ACTIVE = /\/(JavaScript|JS|Launch|EmbeddedFile|EmbeddedFiles|RichMedia|XFA|GoToE|SubmitForm|ImportData)\b/;

/**
 * The PDF's structure (object dictionaries, trailer) with every stream body blanked out.
 * Stream bodies hold page drawings, fonts and image data, whose bytes can contain "/JS" or
 * "/Encrypt" by pure chance (a scanned page's ASCII85 image data did exactly that), so
 * checks for active content and encryption must only look at the structure.
 */
export function pdfStructure(s: string): string {
  return s.replace(/\bstream\r?\n[\s\S]*?\bendstream\b/g, "stream endstream");
}

export async function inspectPdf(bytes: Uint8Array, maxPages: number): Promise<{ pageCount: number }> {
  const head = latin1(bytes.subarray(0, 1024));
  if (!head.startsWith("%PDF-")) throw new HttpError(422, "not_pdf", "This file is not a valid PDF.");
  const s = latin1(bytes);
  if (!/%%EOF\s*$/.test(s.slice(-2048))) throw new HttpError(422, "corrupt_file", "The PDF appears to be incomplete or damaged.");
  const structure = pdfStructure(s);
  if (/\/Encrypt\b/.test(structure)) throw new HttpError(422, "encrypted_file", "Password-protected or encrypted PDFs are not supported. Remove the password (for example, print it to a new PDF) and try again.");
  if (ACTIVE.test(structure) || ACTIVE.test(await objectStreamText(bytes, s))) {
    throw new HttpError(422, "active_content", "This PDF contains scripts, attachments or interactive content, which TAXXY doesn't accept. Print it to a new PDF and try again.");
  }
  // Object streams can hide /JavaScript from a plain scan; flag them for a deeper check later.
  const pageCount = countPages(s);
  if (pageCount === 0) throw new HttpError(422, "corrupt_file", "The PDF has no readable pages.");
  if (pageCount > maxPages) throw new HttpError(422, "too_many_pages", `The PDF has more than ${maxPages} pages.`);
  return { pageCount };
}

/** Decompressed contents of /Type /ObjStm object streams, where dictionaries (and /JavaScript) can hide. */
async function objectStreamText(bytes: Uint8Array, s: string): Promise<string> {
  let out = "";
  for (const [, o] of indexObjects(bytes, s)) {
    if (o.streamStart < 0 || !/\/Type\s*\/ObjStm\b/.test(o.dict) || !/\/FlateDecode\b/.test(o.dict)) continue;
    try {
      out += latin1(await inflateBounded(bytes.subarray(o.streamStart, o.streamEnd), "deflate", 8 * 1024 * 1024)) + "\n";
    } catch {
      /* unreadable object stream: the structure scan above still applies */
    }
    if (out.length > 16 * 1024 * 1024) break;
  }
  return out;
}

function countPages(s: string): number {
  // Prefer the root page tree's /Count (max of /Type /Pages counts); fall back to /Type /Page objects.
  let maxCount = 0;
  for (const m of s.matchAll(/\/Type\s*\/Pages\b[^]*?\/Count\s+(\d+)/g)) {
    const n = Number(m[1]);
    if (n > maxCount && n < 100000) maxCount = n;
  }
  const leafs = (s.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
  return Math.max(maxCount, leafs);
}

interface PdfObject {
  dict: string;
  streamStart: number;
  streamEnd: number;
}

function indexObjects(bytes: Uint8Array, s: string): Map<number, PdfObject> {
  const objs = new Map<number, PdfObject>();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const num = Number(m[1]);
    const bodyStart = m.index + m[0].length;
    const endObj = s.indexOf("endobj", bodyStart);
    if (endObj < 0) break;
    const body = s.slice(bodyStart, endObj);
    const st = body.search(/stream\r?\n/);
    let dict = body;
    let streamStart = -1;
    let streamEnd = -1;
    if (st >= 0) {
      dict = body.slice(0, st);
      const nl = body.slice(st).match(/stream\r?\n/)![0].length;
      streamStart = bodyStart + st + nl;
      const es = s.lastIndexOf("endstream", endObj);
      streamEnd = es > streamStart ? es : -1;
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      if (len) {
        const l = Number(len[1]);
        if (streamStart + l <= bytes.length) streamEnd = streamStart + l;
      }
    }
    objs.set(num, { dict, streamStart, streamEnd });
    re.lastIndex = endObj + 6;
  }
  return objs;
}

function decodePdfString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = raw[++i];
    if (n === undefined) break;
    if (n === "n") out += "\n";
    else if (n === "r") out += "\r";
    else if (n === "t") out += "\t";
    else if (n === "b" || n === "f") out += "";
    else if (n === "\r" || n === "\n") {
      if (n === "\r" && raw[i + 1] === "\n") i++;
    } else if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(raw[i + 1] ?? "")) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else out += n;
  }
  return out;
}

/** Extracts text-showing operators (Tj, TJ, ', ") from a decoded content stream. */
export function textFromContentStream(cs: string): string {
  const lines: string[] = [];
  let line = "";
  const tokenRe = /\((?:\\[\s\S]|[^\\)])*\)|\[(?:\((?:\\[\s\S]|[^\\)])*\)|[^\]])*\]\s*TJ|T\*|Td|TD|Tm|ET|Tj|'|"/g;
  let lastString: string | null = null;
  let m: RegExpExecArray | null;
  // Simple parenthesis-balanced string scanning is approximated by the regex above;
  // nested unescaped parentheses are rare in generated financial PDFs.
  while ((m = tokenRe.exec(cs))) {
    const t = m[0];
    if (t.startsWith("(")) {
      lastString = decodePdfString(t.slice(1, -1));
    } else if (t.startsWith("[")) {
      const arr = t.slice(1, t.lastIndexOf("]"));
      let piece = "";
      for (const sm of arr.matchAll(/\((?:\\[\s\S]|[^\\)])*\)|(-?\d+(?:\.\d+)?)/g)) {
        if (sm[0].startsWith("(")) piece += decodePdfString(sm[0].slice(1, -1));
        else if (Number(sm[1]) < -200) piece += " ";
      }
      line += piece;
      lastString = null;
    } else if (t === "Tj" && lastString !== null) {
      line += lastString;
      lastString = null;
    } else if ((t === "'" || t === '"') && lastString !== null) {
      lines.push(line);
      line = lastString;
      lastString = null;
    } else if (t === "T*" || t === "Td" || t === "TD" || t === "Tm" || t === "ET") {
      if (line.trim()) lines.push(line);
      line = "";
      lastString = null;
    }
  }
  if (line.trim()) lines.push(line);
  return lines.join("\n");
}

function usable(text: string): boolean {
  const t = text.replace(/\s+/g, "");
  if (t.length < 20) return false;
  const printable = (t.match(/[A-Za-z0-9$€£.,:;%()\-/&'"#@+]/g) ?? []).length;
  return printable / t.length > 0.85;
}

function ascii85(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let group: number[] = [];
  const s = latin1(data);
  const end = s.indexOf("~>");
  const body = (end >= 0 ? s.slice(0, end) : s).replace(/^<~/, "");
  for (const ch of body) {
    if (/\s/.test(ch)) continue;
    if (ch === "z" && group.length === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    const c = ch.charCodeAt(0) - 33;
    if (c < 0 || c > 84) throw new Error("bad a85");
    group.push(c);
    if (group.length === 5) {
      let v = 0;
      for (const g of group) v = v * 85 + g;
      out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
      group = [];
    }
  }
  if (group.length) {
    const n = group.length;
    while (group.length < 5) group.push(84);
    let v = 0;
    for (const g of group) v = v * 85 + g;
    const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out.push(...bytes.slice(0, n - 1));
  }
  return new Uint8Array(out);
}

function asciiHex(data: Uint8Array): Uint8Array {
  const s = latin1(data).replace(/>.*$/s, "").replace(/[^0-9a-fA-F]/g, "");
  const out = new Uint8Array(Math.ceil(s.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt((s.slice(i * 2, i * 2 + 2) + "0").slice(0, 2), 16);
  return out;
}

async function streamText(bytes: Uint8Array, o: PdfObject, budget: { left: number }): Promise<string> {
  if (o.streamStart < 0 || o.streamEnd <= o.streamStart) return "";
  let data: Uint8Array = bytes.subarray(o.streamStart, o.streamEnd);
  const fm = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(o.dict);
  const filters = fm ? [...fm[1].matchAll(/\/(\w+)/g)].map((x) => x[1]) : [];
  try {
    for (const f of filters) {
      if (budget.left <= 0) return "";
      if (f === "FlateDecode" || f === "Fl") data = await inflateBounded(data, "deflate", Math.min(budget.left, 8 * 1024 * 1024));
      else if (f === "ASCII85Decode" || f === "A85") data = ascii85(data);
      else if (f === "ASCIIHexDecode" || f === "AHx") data = asciiHex(data);
      else return ""; // LZW, DCT, JBIG2, crypt etc.: not text we can read
    }
  } catch {
    return "";
  }
  budget.left -= data.length;
  return textFromContentStream(latin1(data));
}

export async function extractPdfText(bytes: Uint8Array, maxPages: number, maxInflate = 40 * 1024 * 1024): Promise<PdfInfo> {
  const { pageCount } = await inspectPdf(bytes, maxPages);
  const s = latin1(bytes);
  const objs = indexObjects(bytes, s);
  const budget = { left: maxInflate };

  // Object streams may contain active-content dictionaries; inspect them too.
  for (const o of objs.values()) {
    if (/\/Type\s*\/ObjStm\b/.test(o.dict) && /\/FlateDecode/.test(o.dict) && o.streamStart >= 0) {
      try {
        const inner = latin1(await inflateBounded(bytes.subarray(o.streamStart, o.streamEnd), "deflate", 8 * 1024 * 1024));
        if (ACTIVE.test(inner)) {
          throw new HttpError(422, "active_content", "This PDF contains scripts, attachments or interactive content, which TAXXY doesn't accept. Print it to a new PDF and try again.");
        }
      } catch (e) {
        if (e instanceof HttpError && e.code === "active_content") throw e;
      }
    }
  }

  // Follow page objects in file order when they are plain objects.
  const pageObjs = [...objs.entries()].filter(([, o]) => /\/Type\s*\/Page(?![s\w])/.test(o.dict));
  let pages: string[] | null = null;
  if (pageObjs.length === pageCount) {
    const ordered = orderPages(objs, pageObjs.map(([n]) => n));
    pages = [];
    for (const n of ordered) {
      const o = objs.get(n)!;
      const refs: number[] = [];
      const arr = /\/Contents\s*\[([^\]]*)\]/.exec(o.dict);
      if (arr) for (const r of arr[1].matchAll(/(\d+)\s+\d+\s+R/g)) refs.push(Number(r[1]));
      else {
        const one = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(o.dict);
        if (one) refs.push(Number(one[1]));
      }
      let text = "";
      for (const r of refs) {
        const c = objs.get(r);
        if (c) text += (text ? "\n" : "") + (await streamText(bytes, c, budget));
      }
      pages.push(text);
    }
  }
  let text = pages ? pages.join("\n\n") : "";
  if (!pages) {
    const parts: string[] = [];
    for (const o of objs.values()) {
      if (o.streamStart >= 0 && !/\/Subtype\s*\/Image|\/Type\s*\/(XObject|ObjStm|XRef|Metadata)|\/Length1|FontFile/.test(o.dict)) {
        const t = await streamText(bytes, o, budget);
        if (t.trim()) parts.push(t);
      }
    }
    text = parts.join("\n\n");
  }
  const ok = usable(text);
  return { pageCount, pages: ok ? pages : null, text: ok ? text : "", usableText: ok };
}

function orderPages(objs: Map<number, PdfObject>, pageNums: number[]): number[] {
  // Walk from the root /Pages node via /Kids to get reading order; fall back to file order.
  const pagesNodes = [...objs.entries()].filter(([, o]) => /\/Type\s*\/Pages\b/.test(o.dict));
  const root = pagesNodes.find(([, o]) => !/\/Parent\s+\d+\s+\d+\s+R/.test(o.dict));
  if (!root) return pageNums;
  const out: number[] = [];
  const seen = new Set<number>();
  const walk = (n: number, depth: number) => {
    if (seen.has(n) || depth > 32) return;
    seen.add(n);
    const o = objs.get(n);
    if (!o) return;
    if (/\/Type\s*\/Page(?![s\w])/.test(o.dict)) {
      out.push(n);
      return;
    }
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(o.dict);
    if (kids) for (const k of kids[1].matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(k[1]), depth + 1);
  };
  walk(root[0], 0);
  return out.length === pageNums.length ? out : pageNums;
}
