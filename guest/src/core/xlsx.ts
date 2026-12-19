// Read-only OOXML workbook (.xlsx) parser.
//
// Scope: cached cell values, shared/inline strings, booleans, errors and
// date-formatted numbers. Formulas are never evaluated (only their cached
// result is read). Macro-enabled workbooks, DTDs, external entities and
// encrypted workbooks are rejected. Every part is decompressed under a byte cap.

import { readZipDirectory, readZipEntry, type ZipEntry } from "./zip.ts";
import { HttpError } from "./types.ts";

export interface SheetData {
  name: string;
  rows: { r: number; cells: { ref: string; col: string; value: string; formula: boolean }[] }[];
  truncated: boolean;
}

export interface Workbook {
  sheets: SheetData[];
  cellCount: number;
}

export interface XlsxLimits {
  maxEntries: number;
  maxTotalUncompressed: number;
  maxRatio: number;
  maxPartBytes: number;
  maxSheets: number;
  maxRowsPerSheet: number;
  maxCells: number;
}

const reject = (code: string, msg: string) => new HttpError(422, code, msg);

export function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, g: string) => {
    if (g === "amp") return "&";
    if (g === "lt") return "<";
    if (g === "gt") return ">";
    if (g === "quot") return '"';
    if (g === "apos") return "'";
    const cp = g.startsWith("#x") ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
    return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  });
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag);
  return m ? decodeXmlEntities(m[2] ?? m[3] ?? "") : null;
}

function assertSafeXml(xml: string) {
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) {
    throw reject("unsafe_xml", "The workbook contains XML features TAXXY does not accept.");
  }
}

function textOf(fragment: string): string {
  // Concatenate <t> nodes (handles rich text runs), ignore phonetic <rPh>.
  const noPh = fragment.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let out = "";
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(noPh))) out += decodeXmlEntities(m[1] ?? "");
  return out;
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateFormatCode(code: string): boolean {
  const stripped = code
    .replace(/"[^"]*"/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\\./g, "");
  return /[dmyhs]/i.test(stripped) && !/^[#0.,%\s]*$/.test(stripped);
}

function excelSerialToIso(serial: number): string {
  // 1900 date system (Excel's 1900 leap-year bug: serials >= 61 are offset by one day).
  const days = Math.floor(serial);
  const ms = Math.round((serial - days) * 86400000);
  const base = Date.UTC(1899, 11, 30);
  const d = new Date(base + days * 86400000 + ms);
  const iso = d.toISOString();
  return ms === 0 ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
}

export function colToLetters(n: number): string {
  let s = "";
  n++;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function resolveTarget(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

export async function parseXlsx(buf: Uint8Array, limits: XlsxLimits): Promise<Workbook> {
  const entries = readZipDirectory(buf, {
    maxEntries: limits.maxEntries,
    maxTotalUncompressed: limits.maxTotalUncompressed,
    maxRatio: limits.maxRatio,
  });
  const byName = new Map<string, ZipEntry>(entries.map((e) => [e.name, e]));
  const read = async (name: string): Promise<string | null> => {
    const e = byName.get(name);
    if (!e) return null;
    const bytes = await readZipEntry(buf, e, limits.maxPartBytes);
    const xml = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    assertSafeXml(xml);
    return xml;
  };

  const contentTypes = await read("[Content_Types].xml");
  if (!contentTypes || !byName.has("xl/workbook.xml")) {
    throw reject("not_xlsx", "This doesn't look like an Excel workbook (.xlsx).");
  }
  if (
    byName.has("xl/vbaProject.bin") ||
    /macroEnabled|vbaProject|ms-excel\.sheet\.binary/i.test(contentTypes) ||
    entries.some((e) => /activeX|vbaProject|\.bin$/i.test(e.name) && !/printerSettings/i.test(e.name))
  ) {
    throw reject("macro_content", "Workbooks with macros or ActiveX content are not accepted. Save as a plain .xlsx and try again.");
  }

  const workbook = (await read("xl/workbook.xml")) ?? "";
  const rels = (await read("xl/_rels/workbook.xml.rels")) ?? "";
  const relTargets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = attr(m[1], "Id");
    const target = attr(m[1], "Target");
    const mode = attr(m[1], "TargetMode");
    if (id && target && mode !== "External") relTargets.set(id, resolveTarget("xl/workbook.xml", target));
  }
  const sheetDefs: { name: string; path: string }[] = [];
  for (const m of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = attr(m[1], "name") ?? `Sheet${sheetDefs.length + 1}`;
    const rid = attr(m[1], "r:id") ?? attr(m[1], "id");
    const path = rid ? relTargets.get(rid) : undefined;
    if (path && byName.has(path)) sheetDefs.push({ name, path });
  }
  if (sheetDefs.length === 0) throw reject("empty_workbook", "The workbook has no readable worksheets.");
  if (sheetDefs.length > limits.maxSheets) {
    throw reject("too_many_sheets", `The workbook has more than ${limits.maxSheets} sheets.`);
  }

  const sharedXml = await read("xl/sharedStrings.xml");
  const shared: string[] = [];
  if (sharedXml) for (const m of sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\s*\/>/g)) shared.push(textOf(m[1] ?? ""));

  const stylesXml = await read("xl/styles.xml");
  const dateStyle: boolean[] = [];
  if (stylesXml) {
    const custom = new Map<number, string>();
    for (const m of stylesXml.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
      const id = Number(attr(m[1], "numFmtId"));
      const code = attr(m[1], "formatCode") ?? "";
      custom.set(id, code);
    }
    const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? "";
    for (const m of cellXfs.matchAll(/<xf\b([^>]*?)(?:\/>|>)/g)) {
      const id = Number(attr(m[1], "numFmtId") ?? "0");
      dateStyle.push(BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormatCode(custom.get(id) ?? "")));
    }
  }

  const sheets: SheetData[] = [];
  let cellCount = 0;
  for (const def of sheetDefs) {
    const xml = (await read(def.path)) ?? "";
    const data = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml)?.[1] ?? "";
    const sheet: SheetData = { name: def.name, rows: [], truncated: false };
    let rowIndex = 0;
    for (const rm of data.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
      rowIndex++;
      if (sheet.rows.length >= limits.maxRowsPerSheet) {
        sheet.truncated = true;
        break;
      }
      const r = Number(attr(rm[1] ?? rm[3] ?? "", "r") ?? rowIndex);
      const cells: SheetData["rows"][number]["cells"] = [];
      let colIdx = 0;
      for (const cm of (rm[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const a = cm[1];
        const inner = cm[2] ?? "";
        const ref = attr(a, "r") ?? `${colToLetters(colIdx)}${r}`;
        const col = ref.replace(/[0-9]/g, "");
        colIdx++;
        const t = attr(a, "t") ?? "n";
        const s = Number(attr(a, "s") ?? "0");
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        const formula = /<f\b/.test(inner);
        let value = "";
        if (t === "s") value = shared[Number(v)] ?? "";
        else if (t === "inlineStr") value = textOf(/<is>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? "");
        else if (t === "b") value = v === "1" ? "TRUE" : v === "0" ? "FALSE" : "";
        else if (t === "e") value = decodeXmlEntities(v ?? "");
        else if (t === "str") value = decodeXmlEntities(v ?? "");
        else if (v !== undefined) {
          const n = Number(v);
          value = Number.isFinite(n) && dateStyle[s] ? excelSerialToIso(n) : decodeXmlEntities(v);
        }
        if (value === "") continue;
        cells.push({ ref, col, value, formula });
        cellCount++;
        if (cellCount > limits.maxCells) {
          throw reject("too_many_cells", `The workbook has more than ${limits.maxCells.toLocaleString("en-US")} filled cells.`);
        }
      }
      if (cells.length) sheet.rows.push({ r, cells });
    }
    sheets.push(sheet);
  }
  return { sheets, cellCount };
}

// --------------------------------------------------------------- XLSX writer

const esc = (s: string) =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Builds a minimal, valid .xlsx with inline-string cells only (no formulas are ever written). */
export function buildXlsx(sheets: { name: string; rows: string[][] }[], zip: (f: { name: string; data: Uint8Array }[]) => Uint8Array) {
  const te = new TextEncoder();
  const safeName = (n: string, i: number) => (n.replace(/[[\]:*?/\\]/g, " ").slice(0, 31).trim() || `Sheet${i + 1}`);
  const files: { name: string; data: Uint8Array }[] = [];
  const ct = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    ...sheets.map(
      (_s, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    ),
    "</Types>",
  ].join("");
  files.push({ name: "[Content_Types].xml", data: te.encode(ct) });
  files.push({
    name: "_rels/.rels",
    data: te.encode(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
  });
  files.push({
    name: "xl/workbook.xml",
    data: te.encode(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
        .map((s, i) => `<sheet name="${esc(safeName(s.name, i))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join("")}</sheets></workbook>`,
    ),
  });
  files.push({
    name: "xl/_rels/workbook.xml.rels",
    data: te.encode(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map(
          (_s, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join("")}</Relationships>`,
    ),
  });
  sheets.forEach((s, i) => {
    const rows = s.rows
      .map(
        (row, ri) =>
          `<row r="${ri + 1}">${row
            .map((v, ci) => `<c r="${colToLetters(ci)}${ri + 1}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`)
            .join("")}</row>`,
      )
      .join("");
    files.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: te.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
      ),
    });
  });
  return zip(files);
}
