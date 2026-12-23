// Real-browser test of the built GitHub Pages site (_site/), served under /taxxyfinint/.
// Real: file uploads, pdf.js text extraction, Tesseract OCR (when vendor/tesseract is built), parsing,
// local breakdown, Q&A, session wipe, storage and CSP. MOCKED: the GDELT and Wikipedia responses
// (so CI doesn't depend on a third party); the live news check runs against the real site.
//
// Run: node scripts/build-pages.mjs && node test/e2e/site.e2e.mjs

import { createServer } from "node:http";
import { readFileSync, existsSync, writeFileSync, mkdtempSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = join(root, "_site");
const fx = (n) => join(root, "test/fixtures", n);
const OCR = existsSync(join(site, "vendor/tesseract/tesseract.min.js"));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".gz": "application/gzip", ".pdf": "application/pdf", ".png": "image/png", ".csv": "text/csv", ".json": "application/json" };
const server = createServer((req, res) => {
  const p = decodeURIComponent((req.url ?? "/").split("?")[0]).replace(/^\/taxxyfinint/, "") || "/";
  const file = join(site, p === "/" ? "index.html" : p);
  if (!file.startsWith(site) || !existsSync(file)) return res.writeHead(404).end("nf");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
}).listen(8820);
const BASE = "http://localhost:8820/taxxyfinint/";

const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true });
    console.log(`✔ ${name}${note ? ` — ${note}` : ""} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`✖ ${name}\n   ${String(e?.stack ?? e).split("\n").slice(0, 5).join("\n   ")}`);
    await page.screenshot({ path: join(tmpdir(), `fail-${results.length}.png`) }).catch(() => {});
  }
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const outbound = [];
await ctx.route("**/*", (route) => {
  const u = route.request().url();
  if (u.startsWith("http://localhost:8820/")) return route.continue();
  outbound.push(u);
  if (u.startsWith("https://api.gdeltproject.org/")) {
    return route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*" },
      contentType: "application/json",
      body: JSON.stringify({ articles: [
        { url: "https://news.example/google-1", title: "Google announces new AI features", seendate: "20261222T063000Z", domain: "news.example", sourcecountry: "United States" },
        { url: "https://other.example/google-2", title: "Alphabet shares rise", seendate: "20261221T120000Z", domain: "other.example" },
      ] }),
    });
  }
  if (u.startsWith("https://hn.algolia.com/")) {
    return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ hits: [{ title: "Google releases a new chip", url: "https://blog.example/google-chip", created_at: new Date(Date.now() - 7200e3).toISOString(), points: 210, objectID: "42" }] }) });
  }
  if (u.startsWith("https://en.wikipedia.org/w/api.php")) return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ query: { search: [{ title: "Google" }] } }) });
  if (u.startsWith("https://en.wikipedia.org/api/rest_v1/")) return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ type: "standard", title: "Google", extract: "Google LLC is an American technology company.", content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Google" } } }) });
  return route.abort();
});
const page = await ctx.newPage();
const consoleErrors = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
page.on("pageerror", (e) => consoleErrors.push(String(e)));

const upload = async (name) => {
  await page.locator("input[type=file]").setInputFiles(name.startsWith("/") ? name : fx(name));
};
const docReady = async (name, timeout = 120000) => {
  await page.getByRole("heading", { level: 1, name }).waitFor({ timeout });
  await page.locator("aside, .h-fit").getByRole("button", { name: new RegExp(`${name.replace(/[.]/g, "\\.")}.*Ready`) }).waitFor({ timeout });
};
const mainText = () => page.locator("main").innerText();

await step("opens without an account or key; no key or provider prompts anywhere", async () => {
  await page.goto(BASE);
  await page.getByRole("heading", { name: /Read a financial document/ }).waitFor();
  const body = await page.locator("body").innerText();
  assert.doesNotMatch(body, /Groq|Gemini|Settings|Sign in|(?<!no )API key/i);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Start a private session" }).click();
  await page.getByRole("heading", { name: "Ask anything" }).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /Groq|Gemini|Settings|(?<!no )API key/i);
});

await step("text PDF: read in the browser with page numbers; figures quoted with source pages", async () => {
  await upload("text-invoice.pdf");
  await docReady("text-invoice.pdf");
  const t = await mainText();
  assert.match(t, /Read in your browser · no AI/);
  assert.match(t, /Invoice total[\s\S]*\$1,333\.32/);
  assert.match(t, /Subtotal[\s\S]*\$1,234\.56/);
  assert.match(t, /Found in document text/);
  await page.getByRole("button", { name: /Open source A2/ }).first().click();
  const dlg = page.getByRole("dialog");
  await dlg.getByText("Page 2").first().waitFor();
  await dlg.getByText("Invoice total: $1,333.32").waitFor();
  await page.keyboard.press("Escape");
});

await step("Q&A on the PDF: answer quotes the right line and cites page 2", async () => {
  await page.getByRole("tab", { name: "Ask" }).click();
  await page.getByLabel("Ask about your documents").fill("What is the invoice total?");
  await page.keyboard.press("Enter");
  const bubble = page.locator("text=Found by searching your document").first();
  await bubble.waitFor();
  const t = await mainText();
  assert.match(t, /Page 2:.*Invoice total: \$1,333\.32/);
  await page.getByRole("button", { name: "Source A2" }).first().click();
  await page.getByRole("dialog").getByText("Invoice total: $1,333.32").waitFor();
  await page.keyboard.press("Escape");
  await page.getByLabel("Ask about your documents").fill("Who is the shipping carrier?");
  await page.keyboard.press("Enter");
  await page.getByText(/couldn't find that in your document/).waitFor();
});

await step("CSV and multi-sheet XLSX: values from the right rows and sheets", async () => {
  await upload("bank-export.csv");
  await docReady("bank-export.csv");
  let t = await mainText();
  assert.match(t, /Payroll[\s\S]*3,120\.00/);
  assert.match(t, /Rent[\s\S]*-1,850\.00/);
  await upload("pnl-workbook.xlsx");
  await docReady("pnl-workbook.xlsx");
  t = await mainText();
  assert.match(t, /3 sheets/);
  assert.match(t, /Total revenue[\s\S]*128,450\.75/);
  assert.match(t, /September[\s\S]*43,780/);
  await page.getByRole("button", { name: /Open source/ }).first().click();
  await page.getByRole("dialog").getByText(/Sheet "Summary"/).waitFor();
  await page.keyboard.press("Escape");
});

await step("specific errors: encrypted, damaged, fake and oversized files", async () => {
  // Five-document limit: end the session and start fresh.
  await page.getByRole("button", { name: "End session" }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Start a private session" }).click();
  const expect = async (file, re) => {
    await upload(file);
    await page.getByRole("alert").filter({ hasText: re }).waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "Dismiss" }).first().click().catch(() => {});
  };
  await expect("encrypted.pdf", /password-protected|encrypted/i);
  await expect("truncated.pdf", /incomplete or damaged|damaged/i);
  await expect("not-a-pdf.pdf", /named \.pdf but isn't a valid PDF/i);
  const big = join(mkdtempSync(join(tmpdir(), "taxxy-")), "big.pdf");
  writeFileSync(big, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(11 * 1024 * 1024, 32), Buffer.from("\n%%EOF\n")]));
  await expect(big, /larger than/i);
});

if (OCR) {
  await step("scanned PDF (2 image-only pages): real OCR recovers the known values", async () => {
    await upload("scanned-statement.pdf");
    await docReady("scanned-statement.pdf", 240000);
    const t = await mainText();
    assert.match(t, /Text recognised by OCR/);
    assert.match(t, /Balance due[\s\S]*4,321\.09/, "known value from page 2");
    assert.match(t, /Opening balance[\s\S]*2,500\.00/, "known value from page 1");
    await page.getByRole("button", { name: /Open source/ }).first().click();
    await page.getByRole("dialog").getByText(/read by OCR/).first().waitFor();
    await page.getByRole("dialog").getByText(/OCR \d+%/).first().waitFor();
    await page.keyboard.press("Escape");
  });
  await step("mixed PDF: text layer on page 1, OCR on page 2", async () => {
    await upload("mixed-report.pdf");
    await docReady("mixed-report.pdf", 240000);
    const t = await mainText();
    assert.match(t, /Text layer \+ OCR for scanned pages/);
    assert.match(t, /Travel[\s\S]*\$640\.25/);
    assert.match(t, /Report total[\s\S]*1,242\.45/);
  });
  await step("receipt photo: OCR reads the total", async () => {
    await upload("receipt.png");
    await docReady("receipt.png", 240000);
    assert.match(await mainText(), /TOTAL[\s\S]*23\.45/);
  });
  await step("blank scan: specific 'couldn't read any text' error", async () => {
    await upload("blank-scan.pdf");
    await page.getByRole("alert").filter({ hasText: /couldn't read any text/i }).waitFor({ timeout: 240000 });
  });
} else {
  await step("(OCR not built locally) scanned PDF shows a clear 'OCR unavailable' message, never 'unsupported'", async () => {
    await upload("scanned-statement.pdf");
    await page.getByRole("alert").filter({ hasText: /OCR/ }).waitFor({ timeout: 30000 });
    assert.doesNotMatch(await mainText(), /scripts, attachments|not supported/i);
    return "OCR files are installed in CI only";
  });
}

await step("Ask anything (news responses MOCKED here): recent articles with dates and links, background labelled, nothing from documents sent", async () => {
  await page.getByRole("button", { name: /Ask anything/ }).first().click();
  await page.getByRole("button", { name: "What's the latest news about Google?" }).click();
  await page.getByRole("link", { name: "Google announces new AI features" }).waitFor({ timeout: 30000 });
  const t = await mainText();
  assert.match(t, /Recent reporting · news index · past 7 days · 2 articles/i);
  assert.match(t, /Recently shared on Hacker News/i);
  await page.getByRole("link", { name: "Google releases a new chip" }).waitFor();
  assert.match(t, /Dec 22, 2026/);
  assert.match(t, /Background · Wikipedia \(not news\)/i);
  const g = outbound.find((u) => u.startsWith("https://api.gdeltproject.org/"));
  assert.equal(new URL(g).searchParams.get("query"), "Google sourcelang:english");
  await page.getByLabel("Your question").fill("news about card 4111 1111 1111 1111");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByText(/Not sent/).waitFor();
});

await step("no storage, no cookies; End session wipes everything and a reload can't reopen it", async () => {
  const stored = await page.evaluate(async () => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie, idb: (await indexedDB.databases?.())?.length ?? 0, caches: (await caches.keys()).length }));
  assert.deepEqual(stored, { ls: 0, ss: 0, cookie: "", idb: 0, caches: 0 });
  await page.getByRole("button", { name: "End session" }).click();
  await page.getByText("Session ended. Everything was deleted.").waitFor();
  await page.reload();
  await page.getByRole("button", { name: "Start a private session" }).waitFor();
  const fresh = await ctx.newPage();
  await fresh.goto(BASE);
  await fresh.getByRole("button", { name: "Start a private session" }).waitFor();
  assert.doesNotMatch(await fresh.locator("body").innerText(), /text-invoice|scanned-statement/);
  await fresh.close();
});

await step("phone width: no sideways scrolling", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Start a private session" }).click();
  await page.getByRole("heading", { name: "Ask anything" }).waitFor();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 1, `overflow ${over}px`);
});

await step("no console errors or CSP violations; no request to any other host except the news sources", async () => {
  const bad = consoleErrors.filter((e) => !/Failed to load resource: the server responded with a status of 4\d\d/.test(e));
  assert.deepEqual(bad, []);
  const hosts = [...new Set(outbound.map((u) => new URL(u).host))].sort();
  assert.deepEqual(hosts.filter((h) => !["api.gdeltproject.org", "hn.algolia.com", "en.wikipedia.org"].includes(h)), []);
});

await browser.close();
server.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed${OCR ? " (with real OCR)" : " (OCR not built)"}`);
process.exit(failed ? 1 : 0);
