import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeApp, one, rowCount, waitForDocs, readSse } from "./helpers.ts";
import { fixtureDocProvider, fixtureSearchProvider } from "../src/core/providers/fixture.ts";
import { ProviderError, type DocumentProvider } from "../src/core/providers/types.ts";
import { runJob } from "../src/core/jobs.ts";
import { getConfig } from "../src/core/app.ts";

const txt = (s: string) => new TextEncoder().encode(s);

function gatedProvider() {
  const inner = fixtureDocProvider();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let entered!: () => void;
  const started = new Promise<void>((r) => (entered = r));
  const p: DocumentProvider & { calls: number } = {
    ...inner,
    calls: 0,
    async analyze(i) {
      p.calls++;
      entered();
      await gate;
      return inner.analyze(i);
    },
  };
  return { p, release, started };
}

test("ending the session while analysis is running: result discarded, nothing restored", async () => {
  const g = gatedProvider();
  const t = makeApp({ REAL_INTAKE: "public" }, { providers: { doc: g.p } });
  const token = await t.newSession("real");
  await t.call("POST", "/api/documents", { token, bytes: txt("Total: $42.00\nFee: $1.00\n"), headers: { "x-file-name": "a.txt" } });
  await g.started; // provider call in flight
  await t.call("POST", "/api/session/end", { token });
  await new Promise((r) => setTimeout(r, 20)); // cleanup deletes rows/objects while the job is still waiting
  g.release();
  await t.settle();
  await new Promise((r) => setTimeout(r, 20));
  for (const table of ["documents", "fields", "sources", "jobs", "gaps"]) assert.equal(rowCount(t, table), 0, table);
  assert.equal(t.store.allKeys().length, 0);
  assert.equal(one<{ status: string }>(t, "SELECT status FROM sessions").status, "deleted");
  const events = (t.deps.log as unknown as { events: { name: string }[] }).events.map((e) => e.name);
  assert.ok(events.includes("job_result_discarded") || events.includes("job_failed"), events.join(","));
  assert.ok(!events.includes("job_done"), "the late result was not written");
  assert.equal(g.p.calls, 1);
});

test("backend restart mid-job: lease expires, sweeper re-dispatches, job completes once with outcome marked uncertain", async () => {
  const clock = { t: Date.UTC(2026, 11, 19, 16, 0, 0) };
  const env = { REAL_INTAKE: "public", JOB_LEASE_SECONDS: "60" };
  const first = makeApp(env, { providers: { doc: fixtureDocProvider() }, clock });
  const token = await first.newSession("real");
  first.queue.paused = true;
  await first.call("POST", "/api/documents", { token, bytes: txt("Rent: $1,000.00\nWater: $40.00\n"), headers: { "x-file-name": "r.txt" } });
  // Simulate a worker that claimed the job and then crashed (process killed before writing results).
  const job = one<{ id: string }>(first, "SELECT id FROM jobs");
  first.db.raw.prepare("UPDATE jobs SET status='running', lease_owner='dead-worker', lease_until=?, attempts=1 WHERE id=?").run(clock.t + 60_000, job.id);
  first.db.raw.prepare("UPDATE documents SET status='analyzing'").run();
  first.close();

  // "Restart": a new process on the same database and storage.
  const second = makeApp(env, { providers: { doc: fixtureDocProvider() }, dataDir: first.dataDir, clock });
  let st = await second.sweep();
  assert.equal(st.jobsRequeued, 0, "lease still valid");
  clock.t += 61_000;
  await second.call("POST", "/api/session/keepalive", { token, json: {} });
  st = await second.sweep();
  assert.equal(st.jobsRequeued, 1);
  await second.settle();
  const j = one<{ status: string; attempts: number; outcome_uncertain: number }>(second, "SELECT status, attempts, outcome_uncertain FROM jobs");
  assert.deepEqual(j, { status: "succeeded", attempts: 2, outcome_uncertain: 1 });
  const fields = rowCount(second, "fields");
  assert.ok(fields > 0);
  // The dead worker can never write afterwards: its lease token no longer owns the job.
  const late = await second.db
    .prepare("UPDATE jobs SET status='succeeded' WHERE id=?1 AND lease_owner='dead-worker' AND status='running'")
    .bind(job.id)
    .run();
  assert.equal(late.meta.changes, 0);
  // Duplicate dispatches are harmless.
  await second.queue.send({ jobId: job.id });
  await second.queue.send({ jobId: job.id });
  await second.settle();
  assert.equal(rowCount(second, "fields"), fields, "no duplicate rows");
  assert.equal(rowCount(second, "jobs"), 1);
});

test("concurrent duplicate dispatch: exactly one claim wins", async () => {
  const t = makeApp({ REAL_INTAKE: "public" }, { providers: { doc: fixtureDocProvider() } });
  const token = await t.newSession("real");
  t.queue.paused = true;
  await t.call("POST", "/api/documents", { token, bytes: txt("Total: $5.00\n"), headers: { "x-file-name": "x.txt" } });
  const { id } = one<{ id: string }>(t, "SELECT id FROM jobs");
  const cfg = await getConfig(t.deps);
  const results = await Promise.all([runJob(t.deps, cfg, id), runJob(t.deps, cfg, id), runJob(t.deps, cfg, id)]);
  assert.equal(results.filter((r) => r === "done").length, 1);
  assert.equal(results.filter((r) => r === "skipped").length, 2);
});

test("transient provider errors retry with back-off; permanent ones fail visibly", async () => {
  let n = 0;
  const inner = fixtureDocProvider();
  const flaky: DocumentProvider = {
    ...inner,
    async analyze(i) {
      n++;
      if (n === 1) throw new ProviderError("provider_rate_limited", true, false);
      return inner.analyze(i);
    },
  };
  const t = makeApp({ REAL_INTAKE: "public" }, { providers: { doc: flaky } });
  const token = await t.newSession("real");
  await t.call("POST", "/api/documents", { token, bytes: txt("Total: $5.00\n"), headers: { "x-file-name": "x.txt" } });
  await t.settle();
  let d = one<{ status: string; error_code: string }>(t, "SELECT status, error_code FROM documents");
  assert.deepEqual(d, { status: "queued", error_code: "retrying" });
  t.clock.t += 16_000;
  await t.sweep(); // not re-dispatched until 20 s after the last update
  t.clock.t += 5_000;
  await t.sweep();
  await t.settle();
  d = one(t, "SELECT status, error_code FROM documents");
  assert.deepEqual(d, { status: "ready", error_code: null });

  const broken: DocumentProvider = { ...inner, analyze: async () => { throw new ProviderError("provider_auth", false, false); } };
  const t2 = makeApp({ REAL_INTAKE: "public" }, { providers: { doc: broken } });
  const k = await t2.newSession("real");
  await t2.call("POST", "/api/documents", { token: k, bytes: txt("Total: $5.00\n"), headers: { "x-file-name": "x.txt" } });
  const [doc] = await waitForDocs(t2, k);
  assert.equal(doc.status, "failed");
  const list = (await (await t2.call("GET", "/api/documents", { token: k })).json()) as { documents: { error_message: string }[] };
  assert.equal(list.documents[0].error_message, "Document analysis is misconfigured on the server.", "generic message, no provider detail");
});

test("web search: user-confirmed topic only, screened for document values and identifiers, kept separate", async () => {
  const sent: string[] = [];
  const inner = fixtureSearchProvider();
  const t = makeApp({ DEMO_LIVE_AI: "0" }, { providers: { doc: null, search: { ...inner, search: async (i) => { sent.push(i.topic); return inner.search(i); } } } });
  const token = await t.newSession();
  await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "invoice-pdf" } });
  await waitForDocs(t, token);
  const ask = (topic: string, confirmed = true) => t.call("POST", "/api/search", { token, json: { topic, kind: "web", confirmed } });
  assert.equal((await ask("sales tax rules", false)).status, 400, "must be confirmed");
  for (const bad of ["Northwind Design Studio LLC payment terms", "INV-2026-0142 status", "email billing@northwind.example", "card 4111 1111 1111 1111", "is $3,344.93 too much"]) {
    const body = (await (await ask(bad)).json()) as { blocked: boolean; reasons: string[] };
    assert.equal(body.blocked, true, bad);
  }
  assert.equal(sent.length, 0, "nothing blocked reached the provider");
  const ok = (await (await ask("sales tax on design services 2026")).json()) as { blocked: boolean; results: { url: string; date: string }[] };
  assert.equal(ok.blocked, false);
  assert.deepEqual(sent, ["sales tax on design services 2026"]);
  assert.equal(ok.results[0].date, "2026-12-01");
  // Web results never enter document facts.
  const [doc] = (await (await t.call("GET", "/api/documents", { token })).json() as { documents: { id: string }[] }).documents;
  const detail = JSON.stringify(await (await t.call("GET", `/api/documents/${doc.id}`, { token })).json());
  assert.ok(!detail.includes("Fixture") && !detail.includes("example.com"));
});

test("chat: precomputed suggested answers stream with citations; free-form needs live AI; per-session cap", async () => {
  const t = makeApp({ SESSION_MAX_CHAT: "2" }, { providers: { doc: null } });
  const token = await t.newSession();
  assert.equal((await t.call("POST", "/api/chat", { token, json: { message: "hi" } })).status, 409, "needs a ready document");
  await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "pnl-xlsx" } });
  await waitForDocs(t, token);
  const ev = await readSse(await t.call("POST", "/api/chat", { token, json: { message: "Do the sheets agree with each other?" } }));
  assert.equal(ev[0].data.resultSource, "precomputed");
  assert.deepEqual(ev.at(-1)!.data.citations, ["A2", "A1", "A3"]);
  assert.equal((await t.call("POST", "/api/chat", { token, json: { message: "free form" } })).status, 503);
  await (await t.call("POST", "/api/chat", { token, json: { message: "What was the net margin for the quarter?" } })).text();
  assert.equal((await t.call("POST", "/api/chat", { token, json: { message: "What was the net margin for the quarter?" } })).status, 429);
});

test("exports: CSV/XLSX neutralise formula injection; XLSX opens in openpyxl; JSON/MD carry provenance and disclaimer", async () => {
  const inner = fixtureDocProvider();
  const evil: DocumentProvider = {
    ...inner,
    async analyze(i) {
      const out = await inner.analyze(i);
      out.analysis.fields.push({ category: "other", label: "=cmd|' /C calc'!A0", value: '=HYPERLINK("http://evil.example","x")', origin: "interpretation", confidence: 0.5, source_ref: null, quote: null, formula: null, note: "@SUM(1)" });
      return out;
    },
  };
  const t = makeApp({ REAL_INTAKE: "public" }, { providers: { doc: evil } });
  const token = await t.newSession("real");
  await t.call("POST", "/api/documents", { token, bytes: txt("Total: $5.00\nTax: $0.50\n"), headers: { "x-file-name": "x.txt" } });
  await waitForDocs(t, token);
  const csv = await (await t.call("GET", "/api/export?format=csv", { token })).text();
  assert.ok(csv.includes(`"'=HYPERLINK(""http://evil.example"",""x"")"`));
  assert.ok(!/(^|,)=HYPERLINK/m.test(csv));
  const xr = await t.call("GET", "/api/export?format=xlsx", { token });
  assert.match(xr.headers.get("content-disposition")!, /attachment; filename="taxxy-report-\d{12}\.xlsx"/);
  const path = join(t.dataDir, "out.xlsx");
  writeFileSync(path, new Uint8Array(await xr.arrayBuffer()));
  const py = `import sys,json\nfrom openpyxl import load_workbook\nwb=load_workbook(sys.argv[1])\nws=wb['Fields']\nprint(json.dumps({'sheets':wb.sheetnames,'rows':[[c.value for c in r] for r in ws.iter_rows()]}))`;
  const parsed = JSON.parse(execFileSync("python3", ["-I", "-c", py, path]).toString()) as { sheets: string[]; rows: string[][] };
  assert.deepEqual(parsed.sheets, ["Fields", "Not found", "Chat", "Web", "About"]);
  assert.ok(parsed.rows.flat().every((v) => v === null || !String(v).startsWith("=")), "no live formulas in workbook");
  const md = await (await t.call("GET", "/api/export?format=md", { token })).text();
  assert.match(md, /not tax, legal, accounting or financial advice/);
  const json = JSON.parse(await (await t.call("GET", "/api/export?format=json", { token })).text());
  assert.ok(json.documents[0].fields.every((f: { verification: string; origin: string }) => f.verification && f.origin));
  assert.equal((await t.call("GET", "/api/export?format=exe", { token })).status, 400);
});

test("logs and telemetry never contain document text, prompts, credentials or client addresses", async () => {
  process.env.TAXXY_LOG = "0";
  const t = makeApp({ REAL_INTAKE: "public" }, { providers: { doc: fixtureDocProvider(), search: fixtureSearchProvider() } });
  const token = await t.newSession("real");
  await t.call("POST", "/api/documents", { token, bytes: txt("Secret Payee Zebra: $7,777.77\n"), headers: { "x-file-name": "zebra-secret.txt", "x-taxxy-client-ip": "198.51.100.77" } });
  await waitForDocs(t, token);
  await (await t.call("POST", "/api/chat", { token, json: { message: "What did Zebra get paid?" } })).text();
  await t.call("POST", "/api/session/end", { token });
  await t.settle();
  const log = JSON.stringify((t.deps.log as unknown as { events: unknown[] }).events);
  for (const needle of ["Zebra", "7,777", "zebra-secret", token, token.slice(3, 20), "198.51.100.77", "What did"]) {
    assert.ok(!log.includes(needle), `log leaked ${needle}`);
  }
  assert.ok(log.includes("session_created") && log.includes("job_done") && log.includes("session_data_deleted"));
});
