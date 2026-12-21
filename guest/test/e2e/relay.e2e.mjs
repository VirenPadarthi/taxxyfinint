// Browser verification of the Pages build WITH the shared relay switched on.
// The relay endpoint is intercepted (no real AI calls, no keys).
// Run: TAXXY_RELAY_URL=https://relay.taxxy.test/api/guest-ai node scripts/build-pages.mjs && node test/e2e/relay.e2e.mjs

import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = join(root, "_site");
const RELAY = "https://relay.taxxy.test/api/guest-ai";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".txt": "text/plain" };
const server = createServer((req, res) => {
  const p = (req.url ?? "/").split("?")[0].replace(/^\/taxxyfinint/, "") || "/";
  const file = join(site, p === "/" ? "index.html" : p);
  if (!file.startsWith(site) || !existsSync(file)) return res.writeHead(404).end("nf");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
}).listen(8796);
const BASE = "http://localhost:8796/taxxyfinint/";

const results = [];
const step = async (name, fn) => {
  try {
    const note = await fn();
    results.push(true);
    console.log(`✔ ${name}${note ? ` — ${note}` : ""}`);
  } catch (e) {
    results.push(false);
    console.log(`✖ ${name}\n   ${String(e?.stack ?? e).split("\n").slice(0, 4).join("\n   ")}`);
  }
};

let mode = "ok";
const calls = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.route("https://api.groq.com/**", (r) => r.abort());
await ctx.route(RELAY, async (route) => {
  const req = route.request();
  const cors = { "access-control-allow-origin": "http://localhost:8796", "access-control-allow-headers": "Content-Type", "access-control-allow-methods": "POST, OPTIONS" };
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const body = JSON.parse(req.postData() ?? "{}");
  calls.push({ body, auth: req.headers()["authorization"] ?? null });
  if (mode === "busy") return route.fulfill({ status: 429, headers: cors, contentType: "application/json", body: JSON.stringify({ error: { code: "relay_busy", message: "busy" } }) });
  if (String(body.model).includes("compound")) {
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: "application/json",
      body: JSON.stringify({ choices: [{ message: { content: "**Google** announced new AI features this week.\n\n- Shares rose 2%\n- A new Pixel launched", executed_tools: [{ search_results: { results: [{ title: "Google unveils features", url: "https://news.example/google", content: "Story text", published_date: "2026-12-20" }] } }] } }] }),
    });
  }
  return route.fulfill({
    status: 200,
    headers: cors,
    contentType: "application/json",
    body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ doc_type: "Statement", summary: "Synthetic.", fields: [{ category: "totals", label: "Total", value: "5.00", origin: "document", confidence: 0.9, source_ref: "A1", quote: "Total: 5.00", formula: null, note: null }], not_found: [], transcription: [] }) } }] }),
  });
});
const page = await ctx.newPage();
const consoleErrors = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));

await step("landing says no key is needed and CSP allows the relay", async () => {
  await page.goto(BASE);
  await page.getByText("No sign-up and no API key needed").waitFor();
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  assert.match(csp, /connect-src https:\/\/relay\.taxxy\.test https:\/\/api\.groq\.com/);
  await page.getByLabel("I understand how this session works").check();
  await page.getByRole("button", { name: "Start a session" }).click();
  await page.getByText("Shared AI on").waitFor();
});

await step("Ask anything answers a news question with sources, through the relay, with no credentials", async () => {
  await page.getByRole("heading", { name: "Ask anything" }).waitFor();
  await page.getByLabel("Your question").fill("What's the latest news on Google?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByText("announced new AI features").waitFor();
  await page.getByText("1 source").click();
  await page.getByRole("link", { name: "Google unveils features" }).waitFor();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].auth, null);
  assert.equal(calls[0].body.model, "groq/compound-mini");
  await page.screenshot({ path: join(root, "_site", "..", "relay-ask.png") });
});

await step("an uploaded file is analysed with no key", async () => {
  await page.setInputFiles("#file", { name: "t.txt", mimeType: "text/plain", buffer: Buffer.from("Total: 5.00\n") });
  await page.getByText("Found in document text").waitFor();
  await page.getByText(/Live analysis by Groq .* through TAXXY's shared connection/).waitFor();
  assert.equal(calls.at(-1).body.model, "openai/gpt-oss-120b");
});

await step("a busy relay shows a clear message with Retry, and Retry works", async () => {
  await page.getByRole("button", { name: /Ask anything/ }).click();
  mode = "busy";
  await page.getByLabel("Your question").fill("How do quarterly estimated taxes work?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByText("TAXXY is busy right now").waitFor();
  mode = "ok";
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByText("announced new AI features").first().waitFor();
  await page.getByText("TAXXY is busy right now").waitFor({ state: "detached" });
});

await step("private details are not sent", async () => {
  const n = calls.length;
  await page.getByLabel("Your question").fill("is my card 4111 1111 1111 1111 ok");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByText("Not sent").waitFor();
  assert.equal(calls.length, n);
});

await step("phone width has no sideways scrolling", async () => {
  await page.setViewportSize({ width: 375, height: 800 });
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 1, `overflow ${over}px`);
  await page.screenshot({ path: join(root, "relay-mobile.png") });
});

await step("no console errors (CSP or script)", async () => {
  assert.deepEqual(consoleErrors.filter((e) => !/429|Failed to load resource/.test(e)), []);
});

await browser.close();
server.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} relay checks passed`);
process.exit(failed ? 1 : 0);
