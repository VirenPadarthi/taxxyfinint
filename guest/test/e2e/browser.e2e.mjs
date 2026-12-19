// Browser verification against the local server (real Chrome via Playwright).
// Run:  node test/e2e/browser.e2e.mjs   (env PLAYWRIGHT_MODULE / CHROME_PATH to override)
// Uses the fixture providers only: no network calls to AI or search providers.

import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const results = [];
const step = async (name, fn) => {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, note: note ?? "" });
    console.log(`✔ ${name}${note ? ` — ${note}` : ""}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, note: String(e?.message ?? e).slice(0, 400) });
    console.log(`✖ ${name}\n   ${String(e?.stack ?? e).split("\n").slice(0, 4).join("\n   ")}`);
  }
};

function startServer(port, env) {
  const dataDir = mkdtempSync(join(tmpdir(), "taxxy-e2e-"));
  const child = spawn(process.execPath, [join(root, "src/node/server.ts")], {
    env: { ...process.env, PORT: String(port), TAXXY_DATA_DIR: dataDir, RATE_LIMIT_SECRET: "e2e", ALLOW_FIXTURE_PROVIDER: "1", DOC_PROVIDER: "fixture", SEARCH_PROVIDER: "fixture", NODE_NO_WARNINGS: "1", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs = [];
  child.stdout.on("data", (d) => logs.push(String(d)));
  child.stderr.on("data", (d) => logs.push(String(d)));
  return { child, dataDir, logs, base: `http://localhost:${port}` };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp(base) {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${base}/api/config`)).ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error("server did not start");
}
const objects = (dataDir) => (existsSync(join(dataDir, "objects")) ? readdirSync(join(dataDir, "objects")) : []);
const sessionStatus = async (base, token) => (await fetch(`${base}/api/session`, { headers: { authorization: `Bearer ${token}` } })).status;

const main = startServer(8791, { REAL_INTAKE: "staging", STAGING_INTAKE_KEY: "e2e-staging-key", SWEEP_INTERVAL_SECONDS: "2" });
const short = startServer(8792, { IDLE_TIMEOUT_SECONDS: "8", MAX_LIFETIME_SECONDS: "30", SWEEP_INTERVAL_SECONDS: "2", CLEANUP_INTERVAL_SECONDS: "2", PURGE_GRACE_SECONDS: "4", TOUCH_THROTTLE_SECONDS: "0" });
await waitUp(main.base);
await waitUp(short.base);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-background-networking"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const consoleErrors = [];
let lastToken = null;
context.on("request", (r) => {
  const a = r.headers()["authorization"];
  if (a?.startsWith("Bearer ")) lastToken = a.slice(7);
  assert.ok(!r.url().includes("tx_"), "credential never appears in a URL");
});
const page = await context.newPage();
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
page.on("pageerror", (e) => consoleErrors.push(String(e)));
page.on("dialog", (d) => d.accept()); // beforeunload prompts

async function startDemo(p) {
  await p.getByLabel("I've read how this session works.").check();
  await p.getByRole("button", { name: "Start the synthetic demo" }).click();
  await p.getByRole("button", { name: "End session and delete data" }).waitFor();
}

await step("HTML, script and stylesheet responses carry CSP and security headers; no cookies", async () => {
  for (const path of ["/", "/app.js", "/styles.css", "/api/config"]) {
    const r = await fetch(main.base + path);
    assert.match(r.headers.get("content-security-policy") ?? "", /default-src 'none'/, path);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(r.headers.get("cache-control"), "no-store, max-age=0", path);
    assert.equal(r.headers.get("set-cookie"), null, path);
  }
});

await step("landing: disclosure before starting, every form control labelled, keyboard-only start", async () => {
  await page.goto(main.base + "/");
  await page.getByText("Before you start").waitFor();
  const unlabeled = await page.evaluate(() =>
    [...document.querySelectorAll("input, select, textarea")].filter((el) => !(el.labels && el.labels.length) && !el.getAttribute("aria-label")).map((el) => el.outerHTML),
  );
  assert.deepEqual(unlabeled, []);
  // Keyboard only: focus the checkbox, toggle with Space, press Enter on the button.
  await page.getByLabel("I've read how this session works.").focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  const focused = await page.evaluate(() => document.activeElement?.textContent);
  assert.equal(focused, "Start the synthetic demo");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "End session and delete data" }).waitFor();
  return "started with keyboard";
});

await step("no credential in storage, cookies, URL or history state", async () => {
  const s = await page.evaluate(() => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie, url: location.href, state: history.state }));
  assert.deepEqual(s, { ls: 0, ss: 0, cookie: "", url: main.base + "/", state: null });
  assert.equal((await context.cookies()).length, 0);
  assert.ok(lastToken && /^tx_/.test(lastToken));
});

await step("synthetic sample → breakdown with provenance badges → cited source opens with highlight; Esc returns focus", async () => {
  await page.getByRole("button", { name: /northwind-invoice\.pdf/ }).click();
  await page.getByText("Precomputed", { exact: true }).waitFor();
  await page.getByText("Found in document text").first().waitFor();
  await page.getByText("Calculation re-checked by TAXXY").first().waitFor();
  const opener = page.getByRole("button", { name: "Open source A2" }).first();
  await opener.click();
  const dlg = page.getByRole("dialog");
  await dlg.waitFor();
  const marked = await dlg.locator("mark").first().textContent();
  assert.match(marked, /Subtotal: \$3,090\.00/);
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Open source A2");
  return `highlighted "${marked}"`;
});

await step("workbook sample: discrepancy surfaced and verified by recomputation", async () => {
  await page.getByRole("button", { name: /harbor-cafe-pnl-q3\.xlsx/ }).click();
  await page.getByRole("cell", { name: "Expenses sheet adds up to" }).waitFor();
  const row = page.locator("tr", { hasText: "Difference: Expenses sheet vs Summary" });
  await row.getByText("Calculation re-checked by TAXXY").waitFor();
});

await step("ask: suggested question streams a precomputed answer with clickable citations; free-form refused when live AI is off", async () => {
  await page.getByRole("tab", { name: "Ask" }).click();
  await page.getByRole("button", { name: "Do the sheets agree with each other?" }).click();
  await page.getByText("Precomputed answer (synthetic demo)").waitFor();
  assert.ok((await page.locator(".msg.assistant .cite").count()) >= 3);
  await page.getByLabel("Your question").fill("Tell me something else");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByText(/Live AI chat is turned off right now/).waitFor();
});

await step("web & news: document values blocked before sending; confirmed topic sent and shown separately with date and link", async () => {
  await page.getByRole("tab", { name: "Web & news" }).click();
  await page.getByLabel("Topic to search").fill("Harbor Cafe Co. profit and loss");
  await page.getByRole("button", { name: "Review and search" }).click();
  await page.getByText(/This exact text will be sent to/).waitFor();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByText("Not sent. This topic looks like it contains private details:").waitFor();
  await page.getByLabel("Topic to search").fill("restaurant profit margin benchmarks");
  await page.getByLabel("Search type").selectOption("news");
  await page.getByRole("button", { name: "Review and search" }).click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const link = page.getByRole("link", { name: /Fixture news result/ });
  await link.waitFor();
  assert.equal(await link.getAttribute("rel"), "noopener noreferrer nofollow");
  await page.getByText("example.com · 2026-12-01").waitFor();
  await page.getByText(/Not from your document; check each source/).waitFor();
});

await step("exports download as files (xlsx, csv, md, json)", async () => {
  await page.getByRole("tab", { name: "Export" }).click();
  const names = [];
  for (const label of ["Excel (.xlsx)", "CSV", "Markdown report", "JSON"]) {
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: `Download ${label}` }).click()]);
    names.push(dl.suggestedFilename());
  }
  assert.ok(names.every((n) => /^taxxy-report-\d{12}\.(xlsx|csv|md|json)$/.test(n)), names.join(","));
  return names.join(", ");
});

await step("reload ends access: old credential is rejected and the workspace does not come back", async () => {
  const before = lastToken;
  assert.equal(await sessionStatus(main.base, before), 200);
  await page.reload();
  await page.getByText("Before you start").waitFor();
  await sleep(300);
  assert.equal(await sessionStatus(main.base, before), 401);
  assert.equal(await page.getByText("northwind-invoice.pdf").count() > 0 && (await page.getByRole("button", { name: "End session and delete data" }).isVisible()), false);
});

await step("copied URL / new tab does not restore a running session", async () => {
  await startDemo(page);
  const t = lastToken;
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByText("Before you start").waitFor();
  assert.equal(await other.getByRole("button", { name: "End session and delete data" }).isVisible(), false);
  assert.equal(await sessionStatus(main.base, t), 200, "original tab's session unaffected");
  await other.close();
});

await step("navigating away and back (back/forward): session ended, nothing sensitive shown", async () => {
  await page.getByRole("button", { name: /maple-bank-statement-oct\.csv/ }).click();
  await page.getByRole("cell", { name: "Opening balance" }).waitFor();
  const t = lastToken;
  await page.goto(main.base + "/robots.txt");
  await sleep(300);
  assert.equal(await sessionStatus(main.base, t), 401, "pagehide end request revoked the session");
  await page.goBack();
  await page.waitForLoadState();
  const nav = await page.evaluate(() => performance.getEntriesByType("navigation")[0]?.type);
  const visibleData = await page.getByRole("cell", { name: "Opening balance" }).isVisible().catch(() => false);
  assert.equal(visibleData, false);
  const shown = (await page.getByText("Before you start").count()) ? "landing" : (await page.getByText("Session ended").count()) ? "ended screen" : "other";
  assert.notEqual(shown, "other");
  return `navigation type=${nav}; shown=${shown}`;
});

await step("bfcache-restore handler (synthetic pagehide → pageshow{persisted}): content hidden, server checked, ended screen", async () => {
  // Chrome did not restore TAXXY from the back/forward cache in this run (no-store + beforeunload),
  // so the restore path is exercised by dispatching the same events the browser would fire.
  await page.goto(main.base + "/");
  await startDemo(page);
  await page.getByRole("button", { name: /maple-bank-statement-oct\.csv/ }).click();
  await page.getByRole("cell", { name: "Opening balance" }).waitFor();
  const t = lastToken;
  const hiddenDuring = await page.evaluate(async () => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    const locked = document.body.hasAttribute("data-locked");
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    return locked && document.body.hasAttribute("data-locked");
  });
  assert.equal(hiddenDuring, true, "sensitive content hidden before the server check completes");
  await page.getByRole("heading", { name: "Session ended" }).waitFor();
  assert.equal(await page.getByRole("cell", { name: "Opening balance" }).count(), 0);
  assert.equal(await sessionStatus(main.base, t), 401);
});

await step("End session and delete data: server revokes, storage emptied, ended screen explains", async () => {
  await page.goto(main.base + "/");
  await startDemo(page);
  await page.getByRole("button", { name: /corner-market-receipt\.png/ }).click();
  await page.getByText("Precomputed", { exact: true }).waitFor();
  const t = lastToken;
  assert.ok(objects(main.dataDir).length >= 1);
  await page.getByRole("button", { name: "End session and delete data" }).click();
  await page.getByRole("dialog").getByText(/Files you already downloaded stay on your device/).waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "End session and delete data" }).click();
  await page.getByRole("heading", { name: "Session ended and deletion started" }).waitFor();
  assert.equal(await sessionStatus(main.base, t), 401);
  for (let i = 0; i < 20 && objects(main.dataDir).length; i++) await sleep(100);
  assert.equal(objects(main.dataDir).length, 0, "stored objects deleted");
  const n = await page.evaluate(() => ({ ls: localStorage.length, ss: sessionStorage.length }));
  assert.deepEqual(n, { ls: 0, ss: 0 });
});

await step("mobile layout (390×844): no horizontal scroll; tabs and end control reachable", async () => {
  const m = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await m.goto(main.base + "/");
  await startDemo(m);
  await m.getByRole("button", { name: /maple-bank-statement-oct\.csv/ }).click();
  await m.getByRole("cell", { name: "Opening balance" }).waitFor();
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `overflow ${overflow}px`);
  await m.getByRole("tab", { name: "Export" }).tap();
  await m.getByRole("button", { name: "Download CSV" }).waitFor();
  assert.ok(await m.getByRole("button", { name: "End session and delete data" }).isVisible());
  await m.screenshot({ path: join(tmpdir(), "taxxy-mobile.png"), fullPage: true });
  await m.close();
});

await step("private staging flow: operator key → upload → fixture analysis → live streamed chat with citations", async () => {
  const p = await context.newPage();
  await p.goto(main.base + "/");
  await p.getByLabel("Staging access key").fill("e2e-staging-key");
  await p.getByLabel(/I understand what is sent/).check();
  await p.getByRole("button", { name: "Start a document session" }).click();
  await p.getByText("Drop a file here or").waitFor();
  await p.locator("#file").setInputFiles(join(root, "samples", "maple-bank-statement-oct.csv"));
  await p.getByText("Live analysis by fixture").waitFor({ timeout: 10_000 });
  await p.getByText("Found in document text").first().waitFor();
  await p.getByRole("tab", { name: "Ask" }).click();
  await p.getByLabel("Your question").fill("What was the closing balance?");
  await p.getByRole("button", { name: "Ask", exact: true }).click();
  await p.getByText("Live answer · cites your document only").waitFor();
  assert.ok((await p.locator(".msg.assistant .cite").count()) >= 1);
  await p.close();
});

await step("staging upload refused without the key (server-enforced)", async () => {
  const r = await fetch(main.base + "/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "real", acceptedDisclosure: true }) });
  assert.equal(r.status, 403);
});

// ---------------- shortened timeouts: warning, expiry, deletion timing, offline end ----------------
const sp = await context.newPage();
await step("tab close sends a best-effort end; a killed browser (no end request) is still expired and deleted by the server", async () => {
  // (a) Normal tab close: the pagehide keepalive request revokes the session.
  await sp.goto(short.base + "/");
  await startDemo(sp);
  await sp.getByRole("button", { name: /maple-bank-statement-oct\.csv/ }).click();
  await sp.getByRole("cell", { name: "Opening balance" }).waitFor();
  await sp.getByText(/Your session will end in/).waitFor();
  const closedToken = lastToken;
  await sp.close({ runBeforeUnload: false });
  await sleep(500);
  const afterClose = await sessionStatus(short.base, closedToken);
  assert.equal(afterClose, 401, "tab close ended the session");

  // (b) Browser process killed: no pagehide, no end request. Only the server deadline applies.
  const srv = await chromium.launchServer({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-background-networking"] });
  const b2 = await chromium.connect(srv.wsEndpoint());
  const c2 = await b2.newContext();
  let tok = null;
  c2.on("request", (r) => {
    const a = r.headers()["authorization"];
    if (a?.startsWith("Bearer ")) tok = a.slice(7);
  });
  const p2 = await c2.newPage();
  await p2.goto(short.base + "/");
  await startDemo(p2);
  await p2.getByRole("button", { name: /maple-bank-statement-oct\.csv/ }).click();
  await p2.getByRole("cell", { name: "Opening balance" }).waitFor();
  const endsBefore = (short.logs.join("").match(/session_ended_by_user/g) ?? []).length;
  const info = await (await fetch(`${short.base}/api/session/keepalive`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: "{}" })).json();
  const idleAt = info.session.idleExpiresAt;
  srv.process().kill("SIGKILL"); // whole browser dies: no pagehide, no unload, no keepalive request
  await sleep(300);
  assert.equal(await sessionStatus(short.base, tok), 200, "still valid right after the kill (no end request arrived)");
  let expiredAt = null;
  let deletedAt = null;
  while (Date.now() - idleAt < 30_000) {
    if (!expiredAt && (await sessionStatus(short.base, tok)) === 401) expiredAt = Date.now();
    if (expiredAt && objects(short.dataDir).length === 0) {
      deletedAt = Date.now();
      break;
    }
    await sleep(200);
  }
  assert.ok(expiredAt && deletedAt, "expired and deleted");
  assert.equal((short.logs.join("").match(/session_ended_by_user/g) ?? []).length, endsBefore, "no end request from the killed browser");
  return `tab close → revoked within 0.5 s; killed browser → credential rejected ${((expiredAt - idleAt) / 1000).toFixed(1)} s after the 8 s idle deadline, stored objects gone ${((deletedAt - idleAt) / 1000).toFixed(1)} s after it (sweep every 2 s)`;
});

await step("ending while offline: local access cleared, message explains server-side expiry; server expires it later", async () => {
  const p = await context.newPage();
  await p.goto(short.base + "/");
  await startDemo(p);
  await p.getByRole("button", { name: /statement/ }).click();
  await p.getByRole("cell", { name: "Opening balance" }).waitFor();
  const t = lastToken;
  await context.setOffline(true);
  await p.getByRole("button", { name: "End session and delete data" }).click();
  await p.getByRole("dialog").getByRole("button", { name: "End session and delete data" }).click();
  await p.getByText(/couldn't reach TAXXY to confirm/).waitFor();
  await p.getByText(/still expires on its own/).waitFor();
  await context.setOffline(false);
  assert.equal(await p.getByRole("cell", { name: "Opening balance" }).count(), 0);
  assert.equal(await sessionStatus(short.base, t), 200, "server never received the end request");
  for (let i = 0; i < 60 && (await sessionStatus(short.base, t)) === 200; i++) await sleep(250);
  assert.equal(await sessionStatus(short.base, t), 401, "server-side idle expiry still applies");
  await p.close({ runBeforeUnload: false });
});

await step("no console errors or CSP violations during the run", async () => {
  const relevant = consoleErrors.filter((e) => !/Failed to load resource: the server responded with a status of (401|403|409|503)|net::ERR_INTERNET_DISCONNECTED|ERR_FAILED/.test(e));
  assert.deepEqual(relevant, [], JSON.stringify(relevant));
});

await browser.close();
main.child.kill();
short.child.kill();
const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length }, null, 0));
process.exit(failed.length ? 1 : 0);
