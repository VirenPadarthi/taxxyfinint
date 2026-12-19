import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, one, rowCount, waitForDocs } from "./helpers.ts";

test("session credential: format, storage, missing/malformed/revoked/expired denial", async () => {
  const t = makeApp({ IDLE_TIMEOUT_SECONDS: "60", MAX_LIFETIME_SECONDS: "300" });
  const created = await t.call("POST", "/api/session", { json: { mode: "demo", acceptedDisclosure: true } });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("cache-control"), "no-store, max-age=0");
  assert.equal(created.headers.get("set-cookie"), null, "no cookies are ever set");
  const { token, session } = (await created.json()) as { token: string; session: Record<string, number> };
  assert.match(token, /^tx_[A-Za-z0-9_-]{43}$/);
  // Only a hash is stored.
  const stored = one(t, "SELECT token_hash FROM sessions") as { token_hash: string };
  assert.notEqual(stored.token_hash, token);
  assert.equal(stored.token_hash.length, 64);
  assert.equal(session.absoluteExpiresAt - session.createdAt, 300_000);

  assert.equal((await t.call("GET", "/api/session", { token })).status, 200);
  assert.equal((await t.call("GET", "/api/session")).status, 401, "missing credential");
  assert.equal((await t.call("GET", "/api/session", { headers: { authorization: "Bearer nope" } })).status, 401, "malformed");
  assert.equal((await t.call("GET", "/api/session", { token: `tx_${"A".repeat(43)}` })).status, 401, "unknown");
  const body = (await (await t.call("GET", "/api/documents")).json()) as { error: string };
  assert.equal(body.error, "session_invalid");

  // Expired credential (idle).
  t.clock.t += 61_000;
  const exp = await t.call("GET", "/api/session", { token });
  assert.equal(exp.status, 401);
  const row = one(t, "SELECT status, token_hash, end_reason FROM sessions") as Record<string, unknown>;
  assert.deepEqual(row, { status: "expired", token_hash: null, end_reason: "idle" });

  // Revoked credential.
  const token2 = await t.newSession();
  assert.equal((await t.call("POST", "/api/session/end", { token: token2 })).status, 200);
  assert.equal((await t.call("GET", "/api/session", { token: token2 })).status, 401);
  assert.equal((await t.call("GET", "/api/documents", { token: token2 })).status, 401);
});

test("idle timeout extends only on user actions and never past the absolute limit", async () => {
  const t = makeApp({ IDLE_TIMEOUT_SECONDS: "100", MAX_LIFETIME_SECONDS: "250" });
  const token = await t.newSession();
  // GET requests (polling) do not extend the idle deadline.
  for (let i = 0; i < 3; i++) {
    t.clock.t += 40_000;
    const r = await t.call("GET", "/api/session", { token });
    if (i < 2) assert.equal(r.status, 200);
    else assert.equal(r.status, 401, "polling alone must not keep the session alive");
  }
  const token2 = await t.newSession();
  const start = t.clock.t;
  for (let i = 0; i < 6; i++) {
    t.clock.t += 45_000;
    const r = await t.call("POST", "/api/session/keepalive", { token: token2, json: {} });
    if (t.clock.t - start < 250_000) {
      assert.equal(r.status, 200, `keepalive at +${t.clock.t - start}`);
      const s = ((await r.json()) as { session: { idleExpiresAt: number; absoluteExpiresAt: number } }).session;
      assert.ok(s.idleExpiresAt <= s.absoluteExpiresAt);
    } else assert.equal(r.status, 401, "absolute lifetime is enforced");
  }
});

test("end session is idempotent and non-revealing; repeated requests all return 200", async () => {
  const t = makeApp();
  const token = await t.newSession();
  for (let i = 0; i < 3; i++) {
    const r = await t.call("POST", "/api/session/end", { token });
    assert.equal(r.status, 200);
  }
  assert.equal((await t.call("POST", "/api/session/end", { token: `tx_${"B".repeat(43)}` })).status, 200);
  assert.equal((await t.call("POST", "/api/session/end")).status, 200);
  assert.equal(rowCount(t, "sessions", "status = 'active'"), 0);
});

test("end session revokes, deletes stored objects and rows, then purges the tombstone", async () => {
  const t = makeApp({ PURGE_GRACE_SECONDS: "120" });
  const token = await t.newSession();
  for (const id of ["invoice-pdf", "pnl-xlsx"]) {
    const r = await t.call("POST", "/api/documents/sample", { token, json: { sampleId: id } });
    assert.equal(r.status, 202);
  }
  await waitForDocs(t, token);
  const chat = await t.call("POST", "/api/chat", { token, json: { message: "What is the total due and when is it due?" } });
  assert.equal(chat.status, 200);
  await chat.text();
  assert.ok(rowCount(t, "fields") > 0 && rowCount(t, "sources") > 0 && rowCount(t, "chat_messages") === 2);
  assert.equal(t.store.allKeys().filter((k) => !k.endsWith("/key")).length, 2);
  assert.equal(t.store.allKeys().filter((k) => k.endsWith("/key")).length, 1, "one encryption key object per session");

  await t.call("POST", "/api/session/end", { token });
  await t.settle();
  await new Promise((r) => setTimeout(r, 20));
  for (const table of ["documents", "fields", "sources", "gaps", "jobs", "chat_messages", "web_results"]) {
    assert.equal(rowCount(t, table), 0, `${table} emptied`);
  }
  assert.equal(t.store.allKeys().length, 0, "objects deleted");
  const s = one(t, "SELECT status, token_hash FROM sessions") as Record<string, unknown>;
  assert.deepEqual(s, { status: "deleted", token_hash: null });

  // A late write that slipped in during revocation is caught by the final re-sweep.
  const sid = (one(t, "SELECT id FROM sessions") as { id: string }).id;
  await t.store.put(`s/${sid}/late-object`, new Uint8Array([1, 2, 3]));
  await t.sweep(); // before grace: tombstone remains
  assert.equal(rowCount(t, "sessions"), 1);
  t.clock.t += 121_000;
  const st = await t.sweep();
  assert.equal(st.purged, 1);
  assert.equal(rowCount(t, "sessions"), 0);
  assert.equal(t.store.allKeys().length, 0);
});

test("server-side expiry and cleanup run without any client request (crash / closed tab)", async () => {
  const t = makeApp({ IDLE_TIMEOUT_SECONDS: "5", MAX_LIFETIME_SECONDS: "60", PURGE_GRACE_SECONDS: "30" });
  const token = await t.newSession();
  await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "statement-csv" } });
  await waitForDocs(t, token);
  assert.equal(t.store.allKeys().length, 2, "document + session key");
  t.clock.t += 4_000;
  let st = await t.sweep();
  assert.equal(st.expired, 0, "not yet idle");
  t.clock.t += 2_000; // idle deadline passed; browser is gone
  st = await t.sweep();
  assert.equal(st.expired, 1);
  assert.equal(st.cleaned, 1, "deleted in the same sweep that expired it");
  assert.equal(t.store.allKeys().length, 0);
  assert.equal(rowCount(t, "documents"), 0);
  t.clock.t += 31_000;
  st = await t.sweep();
  assert.equal(st.purged, 1);
  assert.equal(rowCount(t, "sessions"), 0);
});

test("cleanup recovers from a partial deletion failure", async () => {
  const t = makeApp();
  const token = await t.newSession();
  await t.call("POST", "/api/documents/sample", { token, json: { sampleId: "statement-csv" } });
  await waitForDocs(t, token);
  const realDelete = t.store.delete.bind(t.store);
  let failures = 1;
  t.store.delete = async (k) => {
    if (failures-- > 0) throw new Error("simulated R2 outage");
    return realDelete(k);
  };
  await t.call("POST", "/api/session/end", { token });
  await t.settle();
  await new Promise((r) => setTimeout(r, 20));
  let s = one(t, "SELECT status, cleanup_attempts, cleanup_next_at FROM sessions") as Record<string, number | string>;
  assert.equal(s.status, "deleting");
  assert.equal(s.cleanup_attempts, 1);
  assert.ok(t.store.allKeys().some((k) => !k.endsWith("/key")), "document object still present after failed attempt");
  assert.equal((await t.call("GET", "/api/documents", { token })).status, 401, "access is revoked even though deletion is pending");
  await t.sweep(); // backoff not elapsed yet
  assert.ok(t.store.allKeys().length >= 1);
  t.clock.t = (s.cleanup_next_at as number) + 1;
  await t.sweep();
  s = one(t, "SELECT status FROM sessions") as Record<string, string>;
  assert.equal(s.status, "deleted");
  assert.equal(t.store.allKeys().length, 0);
  assert.equal(rowCount(t, "documents"), 0);
});

test("crypto-shredding: document-derived columns are ciphertext at rest; destroying the key leaves copies unreadable", async () => {
  const t = makeApp({ REAL_INTAKE: "public", ALLOW_FIXTURE_PROVIDER: "1", DOC_PROVIDER: "fixture" });
  const token = await t.newSession("real");
  const secret = "Payee Quokka Holdings: $4,321.09";
  await t.call("POST", "/api/documents", { token, bytes: new TextEncoder().encode(`${secret}\n`), headers: { "x-file-name": "quokka.txt" } });
  await waitForDocs(t, token);
  await (await t.call("POST", "/api/chat", { token, json: { message: "Who is Quokka?" } })).text();
  // Simulate a point-in-time copy of the database (what D1 Time Travel would retain).
  const snapshot = new (await import("node:sqlite")).DatabaseSync(":memory:");
  const dump = t.db.raw.prepare("SELECT group_concat(x, char(10)) AS all_text FROM (SELECT name || ' ' || COALESCE(summary,'') AS x FROM documents UNION ALL SELECT label || ' ' || text FROM sources UNION ALL SELECT label || ' ' || value || ' ' || COALESCE(quote,'') FROM fields UNION ALL SELECT content FROM chat_messages)").get() as { all_text: string };
  snapshot.close();
  assert.ok(!dump.all_text.includes("Quokka") && !dump.all_text.includes("4,321.09") && !dump.all_text.includes("quokka.txt"), "no plaintext at rest");
  assert.match(dump.all_text, /v1\./);
  // Through the API the owner still sees plaintext.
  const list = await (await t.call("GET", "/api/documents", { token })).text();
  assert.ok(list.includes("quokka.txt"));
  // End the session: the key object is gone, so the snapshot ciphertext can never be decrypted.
  const sid = one<{ id: string }>(t, "SELECT id FROM sessions").id;
  assert.ok(t.store.allKeys().includes(`s/${sid}/key`));
  await t.call("POST", "/api/session/end", { token });
  await t.settle();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!t.store.allKeys().some((k) => k.startsWith(`s/${sid}/`)), "key and objects deleted");
  const { vaultFor } = await import("../src/core/vault.ts");
  const someCipher = dump.all_text.split(/\s/).find((x) => x.startsWith("v1."))!;
  await assert.rejects(vaultFor(t.store, sid).dec(someCipher), /session_gone/);
});
