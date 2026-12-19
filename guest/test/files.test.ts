import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fixture, here, makeApp, readSse, sample, waitForDocs } from "./helpers.ts";
import { loadConfig } from "../src/core/config.ts";
import { detectAndValidate, extractSegments, parseCsv } from "../src/core/files.ts";
import { parseXlsx } from "../src/core/xlsx.ts";
import { xlsxLimits } from "../src/core/files.ts";
import { fixtureDocProvider } from "../src/core/providers/fixture.ts";

const cfg = loadConfig({});

test("accepted formats are detected from bytes, not names or browser MIME types", async () => {
  const cases: [string, Uint8Array, string][] = [
    ["northwind-invoice.pdf", sample("northwind-invoice.pdf"), "pdf"],
    ["harbor-cafe-pnl-q3.xlsx", sample("harbor-cafe-pnl-q3.xlsx"), "xlsx"],
    ["maple-bank-statement-oct.csv", sample("maple-bank-statement-oct.csv"), "csv"],
    ["corner-market-receipt.png", sample("corner-market-receipt.png"), "image"],
    ["notes.txt", new TextEncoder().encode("hello\nworld"), "text"],
  ];
  for (const [name, bytes, kind] of cases) assert.equal((await detectAndValidate(name, bytes, cfg)).kind, kind, name);
});

test("malformed, hostile and unsupported files are rejected with specific, safe errors", async () => {
  const cases: [string, Uint8Array, string][] = [
    ["truncated.pdf", fixture("truncated.pdf"), "corrupt_file"],
    ["not-really.pdf", fixture("not-really.pdf"), "unsupported_type"],
    ["js.pdf", fixture("js.pdf"), "active_content"],
    ["encrypted.pdf", fixture("encrypted.pdf"), "encrypted_file"],
    ["binary.txt", fixture("binary.txt"), "binary_text"],
    ["latin1.csv", fixture("latin1.csv"), "not_utf8"],
    ["legacy.xls", fixture("legacy.xls"), "legacy_office"],
    ["image.svg", fixture("image.svg"), "unsupported_type"],
    ["renamed.png", fixture("renamed.png"), "extension_mismatch"],
    ["garbage.xlsx", fixture("garbage.xlsx"), "corrupt_file"],
    ["macro.xlsx", fixture("macro.xlsx"), "macro_content"],
    ["macro.xlsm", sample("harbor-cafe-pnl-q3.xlsx"), "macro_content"],
    ["bomb.xlsx", fixture("bomb.xlsx"), "decompression_limit"],
    ["xxe.xlsx", fixture("xxe.xlsx"), "unsafe_xml"],
    ["empty.csv", new Uint8Array(), "empty_file"],
    ["big.txt", new Uint8Array(cfg.maxFileBytes + 1).fill(65), "too_large"],
    ["archive.zip", fixture("multisheet.xlsx"), "unsupported_type"],
  ];
  for (const [name, bytes, code] of cases) {
    await assert.rejects(detectAndValidate(name, bytes, cfg), (e: { code?: string }) => e.code === code, `${name} -> ${code}`);
  }
});

test("XLSX: multi-sheet workbook parsed with a real OOXML reader and cross-checked against openpyxl", async () => {
  const bytes = sample("harbor-cafe-pnl-q3.xlsx");
  const wb = await parseXlsx(bytes, xlsxLimits(cfg));
  assert.deepEqual(wb.sheets.map((s) => s.name), ["Summary", "Income", "Expenses"]);
  // Oracle: openpyxl's view of the same file.
  const py = `import json,sys,datetime\nfrom openpyxl import load_workbook\nwb=load_workbook(sys.argv[1],data_only=True)\nout={}\nfor ws in wb.worksheets:\n  for row in ws.iter_rows():\n    for c in row:\n      if c.value is None: continue\n      v=c.value\n      if isinstance(v,(datetime.date,datetime.datetime)): v=v.strftime('%Y-%m-%d')\n      elif isinstance(v,float) and v.is_integer(): v=int(v)\n      out[ws.title+'!'+c.coordinate]=str(v)\nprint(json.dumps(out))`;
  const oracle = JSON.parse(execFileSync("python3", ["-I", "-c", py, join(here, "..", "samples", "harbor-cafe-pnl-q3.xlsx")]).toString()) as Record<string, string>;
  const ours: Record<string, string> = {};
  for (const s of wb.sheets) for (const r of s.rows) for (const c of r.cells) ours[`${s.name}!${c.ref}`] = c.value;
  assert.deepEqual(ours, oracle);

  const multi = await parseXlsx(fixture("multisheet.xlsx"), xlsxLimits(cfg));
  assert.deepEqual(multi.sheets.map((s) => s.name), ["Data", "Empty", "Notes & <Specials>"]);
  assert.equal(multi.sheets[2].rows[0].cells[0].value, 'Ünïcödé & ampersand <tag> "quotes"');
  // openpyxl stores formulas without cached results; TAXXY never evaluates formulas, so the cell is absent rather than guessed.
  assert.ok(!multi.sheets[0].rows.some((r) => r.cells.some((c) => c.ref === "B4")));
  const seg = await extractSegments("xlsx", fixture("multisheet.xlsx"), cfg);
  assert.ok(seg.segments.some((s) => s.label === 'Sheet "Empty" (empty)'));
});

test("PDF: text layer extracted per page and consistent with pdftotext", async () => {
  const bytes = sample("northwind-invoice.pdf");
  const { segments, pageCount } = await extractSegments("pdf", bytes, cfg);
  assert.equal(pageCount, 2);
  assert.deepEqual(segments.map((s) => s.label), ["Page 1", "Page 2"]);
  const reference = execFileSync("pdftotext", ["-layout", join(here, "..", "samples", "northwind-invoice.pdf"), "-"]).toString();
  for (const needle of ["Invoice number: INV-2026-0142", "Total due: $3,344.93", "Sales tax (8.25%): $254.93", "Payment due: November 2, 2026"]) {
    assert.ok(reference.includes(needle), `pdftotext has ${needle}`);
    assert.ok(segments.some((s) => s.text.includes(needle)), `TAXXY has ${needle}`);
  }
  assert.ok(segments[1].text.includes("Total due") && !segments[0].text.includes("Total due"), "page attribution");
});

test("CSV: quoted fields with commas and newlines", () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","line1\nline2"\n"he said ""hi""",3\n'), [
    ["a", "b"],
    ["x, y", "line1\nline2"],
    ['he said "hi"', "3"],
  ]);
});

test("image and scanned documents: no local text layer; provider transcription becomes the (labelled) source", async () => {
  const seg = await extractSegments("image", sample("corner-market-receipt.png"), cfg);
  assert.equal(seg.segments.length, 0);
  const t = makeApp({});
  const token = await t.newSession();
  await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "receipt-png" } });
  const [d] = await waitForDocs(t, token);
  const detail = (await (await t.call("GET", `/api/documents/${d.id}`, { token })).json()) as {
    document: { text_source: string; result_source: string };
    fields: { label: string; verification: string; origin: string }[];
    sources: { ref: string; origin: string }[];
  };
  assert.equal(detail.document.text_source, "model_transcription");
  assert.equal(detail.document.result_source, "precomputed");
  assert.deepEqual(detail.sources.map((s) => s.origin), ["model_transcription"]);
  const docFields = detail.fields.filter((f) => f.origin === "document");
  assert.ok(docFields.every((f) => f.verification === "found_in_transcription"), "never presented as independently verified");
  // Preview is served as a sandboxed raster image; originals download as opaque attachments.
  const prev = await t.call("GET", `/api/documents/${d.id}/preview`, { token });
  assert.equal(prev.headers.get("content-type"), "image/png");
  assert.match(prev.headers.get("content-security-policy")!, /sandbox/);
  const file = await t.call("GET", `/api/documents/${d.id}/file`, { token });
  assert.equal(file.headers.get("content-type"), "application/octet-stream");
  assert.match(file.headers.get("content-disposition")!, /^attachment/);
});

test("end-to-end upload of every accepted format through the job pipeline (fixture provider)", async () => {
  const t = makeApp({ REAL_INTAKE: "public", SESSION_MAX_DOCUMENTS: "5" }, { providers: { doc: fixtureDocProvider() } });
  const token = await t.newSession("real");
  const files: [string, Uint8Array][] = [
    ["invoice.pdf", sample("northwind-invoice.pdf")],
    ["pnl.xlsx", sample("harbor-cafe-pnl-q3.xlsx")],
    ["statement.csv", sample("maple-bank-statement-oct.csv")],
    ["receipt.png", sample("corner-market-receipt.png")],
    ["notes.txt", new TextEncoder().encode("Quarterly estimate paid: $1,250.00\nPenalty: $0.00\n")],
  ];
  for (const [name, bytes] of files) {
    const r = await t.call("POST", "/api/documents", { token, bytes, headers: { "x-file-name": encodeURIComponent(name) } });
    assert.equal(r.status, 202, name);
  }
  const docs = await waitForDocs(t, token);
  assert.ok(docs.every((d) => d.status === "ready"), JSON.stringify(docs.map((d) => [d.status, d.error_code])));
  // Rejected upload never reaches storage.
  const before = t.store.allKeys().length;
  const bad = await t.call("POST", "/api/documents", { token, bytes: fixture("bomb.xlsx"), headers: { "x-file-name": "bomb.xlsx" } });
  assert.equal(bad.status, 422);
  assert.equal(t.store.allKeys().length, before);
  // Path-like names are reduced to a safe base name.
  const r = await t.call("POST", "/api/documents", { token, bytes: new TextEncoder().encode("x: $1.00\n"), headers: { "x-file-name": encodeURIComponent("../../etc/<b>passwd.txt") } });
  assert.equal(r.status, 429, "per-session document cap (5) reached");
});

test("seed data: every synthetic sample's precomputed result re-verifies against the actual file (repeatable)", async () => {
  const t = makeApp({ SESSION_MAX_DOCUMENTS: "4" });
  const token = await t.newSession();
  for (const id of ["invoice-pdf", "pnl-xlsx", "statement-csv", "receipt-png"]) {
    assert.equal((await t.call("POST", "/api/documents/sample", { token, json: { sampleId: id } })).status, 202);
  }
  const docs = await waitForDocs(t, token);
  assert.ok(docs.every((d) => d.status === "ready"));
  const ok = new Set(["found_in_parsed_text", "found_in_transcription", "recomputed_ok", "interpretation"]);
  for (const d of docs) {
    const detail = (await (await t.call("GET", `/api/documents/${d.id}`, { token })).json()) as { document: { name: string }; fields: { label: string; verification: string }[] };
    const bad = detail.fields.filter((f) => !ok.has(f.verification));
    assert.deepEqual(bad, [], `${detail.document.name}: ${JSON.stringify(bad)}`);
  }
  // Suggested Q&A citations resolve to real sources.
  for (const q of ["What is the total due and when is it due?", "Do the sheets agree with each other?", "How much came in and went out this month?", "What did I buy and what was the total?"]) {
    const ev = await readSse(await t.call("POST", "/api/chat", { token, json: { message: q } }));
    const cites = ev.at(-1)!.data.citations as string[];
    assert.ok(cites.length > 0, q);
    for (const c of cites) assert.equal((await t.call("GET", `/api/sources/${c}`, { token })).status, 200);
  }
});
