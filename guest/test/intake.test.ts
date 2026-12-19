import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, one, waitForDocs } from "./helpers.ts";
import type { DocumentProvider } from "../src/core/providers/types.ts";
import { fixtureDocProvider } from "../src/core/providers/fixture.ts";

function countingProvider() {
  const inner = fixtureDocProvider();
  const p: DocumentProvider & { calls: number } = {
    ...inner,
    calls: 0,
    async analyze(i) {
      p.calls++;
      return inner.analyze(i);
    },
  };
  return p;
}

const txt = new TextEncoder().encode("Statement\nBalance: $10.00\n");

test("real-document intake is off by default and enforced on the server", async () => {
  const prov = countingProvider();
  const t = makeApp({}, { providers: { doc: prov } });
  const cfg = (await (await t.call("GET", "/api/config")).json()) as { realIntake: string };
  assert.equal(cfg.realIntake, "off");
  assert.equal((await t.call("POST", "/api/session", { json: { mode: "real", acceptedDisclosure: true } })).status, 403);
  const demo = await t.newSession("demo");
  const up = await t.call("POST", "/api/documents", { token: demo, bytes: txt, headers: { "x-file-name": "a.txt" } });
  assert.equal(up.status, 403, "demo sessions cannot upload");
  assert.equal(prov.calls, 0);
});

test("staging intake requires the operator key; flag flip stops uploads, storage and provider calls", async () => {
  const prov = countingProvider();
  const t = makeApp({ REAL_INTAKE: "staging", STAGING_INTAKE_KEY: "s3cret-staging-key" }, { providers: { doc: prov } });
  assert.equal((await t.call("POST", "/api/session", { json: { mode: "real", acceptedDisclosure: true } })).status, 403);
  assert.equal(
    (await t.call("POST", "/api/session", { json: { mode: "real", acceptedDisclosure: true }, headers: { "x-taxxy-intake-key": "wrong" } })).status,
    403,
  );
  const token = await t.newSession("real", { "x-taxxy-intake-key": "s3cret-staging-key" });
  const up = await t.call("POST", "/api/documents", { token, bytes: txt, headers: { "x-file-name": "a.txt" } });
  assert.equal(up.status, 202);
  await waitForDocs(t, token);
  assert.equal(prov.calls, 1);

  // Queue a second upload but pause the queue, then the operator switches intake off.
  t.queue.paused = true;
  const up2 = await t.call("POST", "/api/documents", { token, bytes: txt, headers: { "x-file-name": "b.txt" } });
  assert.equal(up2.status, 202);
  t.db.raw.prepare("INSERT INTO operator_flags (key, value, updated_at) VALUES ('real_intake', 'off', 0)").run();
  const before = t.store.allKeys().length;
  const up3 = await t.call("POST", "/api/documents", { token, bytes: txt, headers: { "x-file-name": "c.txt" } });
  assert.equal(up3.status, 403, "upload authorisation re-checked per request");
  assert.equal(t.store.allKeys().length, before, "nothing written to storage");
  t.queue.paused = false;
  await t.queue.send({ jobId: (one<{ id: string }>(t, "SELECT id FROM jobs WHERE status = 'queued'")).id });
  await t.settle();
  const failed = one<{ status: string; error_code: string }>(t, "SELECT status, error_code FROM documents ORDER BY rowid LIMIT 1 OFFSET 1");
  assert.deepEqual(failed, { status: "failed", error_code: "processing_paused" });
  assert.equal(prov.calls, 1, "no provider call after intake was switched off");
});

test("operator pause switches and the spending cap keep the synthetic demo usable", async () => {
  const prov = countingProvider();
  const t = makeApp({ DEMO_LIVE_AI: "1", DAILY_PROVIDER_BUDGET_USD: "0.0001" }, { providers: { doc: prov } });
  let token = await t.newSession();
  await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "statement-csv" } });
  let [doc] = await waitForDocs(t, token);
  assert.equal(doc.status, "ready");
  assert.equal(prov.calls, 1, "first demo call is live");
  const src1 = one<{ result_source: string }>(t, "SELECT result_source FROM documents");
  assert.equal(src1.result_source, "live");
  // Spend recorded by that call exceeds the tiny cap: the next sample falls back to the labelled precomputed result.
  await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "invoice-pdf" } });
  await waitForDocs(t, token);
  const rows = t.db.raw.prepare("SELECT status, result_source, error_code FROM documents ORDER BY rowid").all().map((r) => ({ ...r }));
  assert.equal(rows[1].status, "ready", "synthetic sample stays usable over budget");
  assert.equal(rows[1].result_source, "precomputed", "...and is labelled precomputed");
  assert.equal(prov.calls, 1, "no provider call once the cap is reached");
  // Free-form live chat is refused when over budget; a suggested question still gets its labelled precomputed answer.
  const chat = await t.call("POST", "/api/chat", { token, json: { message: "anything" } });
  assert.equal(chat.status, 503);
  assert.equal(((await chat.json()) as { error: string }).error, "budget_reached");
  const sug = await t.call("POST", "/api/chat", { token, json: { message: "Is the sales tax calculated correctly?" } });
  assert.equal(sug.status, 200);
  assert.match(await sug.text(), /precomputed/);

  // A real upload over budget fails visibly instead of falling back.
  const t2 = makeApp({ REAL_INTAKE: "public", DAILY_PROVIDER_BUDGET_USD: "0" }, { providers: { doc: prov } });
  const rt = await t2.newSession("real");
  await t2.call("POST", "/api/documents", { token: rt, bytes: new TextEncoder().encode("Total: $5.00\n"), headers: { "x-file-name": "x.txt" } });
  const [rd] = await waitForDocs(t2, rt);
  assert.equal(rd.status, "failed");
  assert.equal(rd.error_code, "budget_reached");

  // providers_paused: demo still works with precomputed results and makes no provider call.
  t.db.raw.prepare("INSERT INTO operator_flags (key, value, updated_at) VALUES ('providers_paused', '1', 0)").run();
  token = await t.newSession();
  await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "pnl-xlsx" } });
  [doc] = await waitForDocs(t, token);
  assert.equal(doc.status, "ready");
  const last = one<{ result_source: string }>(t, "SELECT result_source FROM documents ORDER BY rowid DESC LIMIT 1");
  assert.equal(last.result_source, "precomputed");
  assert.equal(prov.calls, 1);
  const cfg = (await (await t.call("GET", "/api/config")).json()) as { demoLiveAi: boolean; providersPaused: boolean };
  assert.equal(cfg.providersPaused, true);
  assert.equal(cfg.demoLiveAi, false);
  // uploads_paused stops adding documents entirely.
  t.db.raw.prepare("INSERT INTO operator_flags (key, value, updated_at) VALUES ('uploads_paused', '1', 0)").run();
  assert.equal((await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "statement-csv" } })).status, 503);
});

test("rate limits: per-client session creation, per-session documents, global active sessions", async () => {
  const t = makeApp({ CLIENT_SESSIONS_PER_HOUR: "2", SESSION_MAX_DOCUMENTS: "1", MAX_ACTIVE_SESSIONS: "3" });
  const h = { "x-taxxy-client-ip": "203.0.113.9" };
  assert.equal((await t.call("POST", "/api/session", { json: { mode: "demo", acceptedDisclosure: true }, headers: h })).status, 201);
  assert.equal((await t.call("POST", "/api/session", { json: { mode: "demo", acceptedDisclosure: true }, headers: h })).status, 201);
  assert.equal((await t.call("POST", "/api/session", { json: { mode: "demo", acceptedDisclosure: true }, headers: h })).status, 429);
  t.clock.t += 3_601_000;
  // Old sessions expired by now; window reset.
  await t.sweep();
  const token = await t.newSession("demo", h);
  assert.equal((await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "statement-csv" } })).status, 202);
  assert.equal((await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "invoice-pdf" } })).status, 429);
  await t.newSession();
  await t.newSession();
  assert.equal((await t.call("POST", "/api/session", { json: { mode: "demo", acceptedDisclosure: true } })).status, 429, "active session cap");
  // Per-client keys are HMACs, not addresses.
  const keys = t.db.raw.prepare("SELECT key FROM usage_counters WHERE bucket = 'client_sessions_hour'").all() as { key: string }[];
  assert.ok(keys.every((k) => /^[0-9a-f]{64}$/.test(k.key) && !k.key.includes("203.0.113.9")));
});
