// Regression tests for PDF intake with real synthetic fixtures (test/fixtures, made by test/fixtures/README).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { detectAndValidate } from "../src/core/files.ts";
import { loadConfig } from "../src/core/config.ts";

const cfg = loadConfig({});
const fx = (n: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));

test("a scanned (image-only) PDF is accepted: image bytes that happen to contain '/JS' are not active content", async () => {
  const bytes = fx("scanned-statement.pdf");
  assert.ok(Buffer.from(bytes).toString("latin1").includes("/JS"), "fixture really contains the false trigger");
  const d = await detectAndValidate("scanned-statement.pdf", bytes, cfg);
  assert.equal(d.kind, "pdf");
  assert.equal(d.pageCount, 2);
});

test("text, mixed and blank-scan PDFs are accepted; real problems get specific errors", async () => {
  for (const n of ["text-invoice.pdf", "mixed-report.pdf", "blank-scan.pdf"]) assert.equal((await detectAndValidate(n, fx(n), cfg)).kind, "pdf", n);
  const cases: [string, string][] = [
    ["encrypted.pdf", "encrypted_file"],
    ["truncated.pdf", "corrupt_file"],
    ["not-a-pdf.pdf", "unsupported_type"],
    ["js.pdf", "active_content"],
  ];
  for (const [n, code] of cases) {
    await assert.rejects(detectAndValidate(n, fx(n), cfg), (e: { code?: string }) => e.code === code, `${n} -> ${code}`);
  }
});
