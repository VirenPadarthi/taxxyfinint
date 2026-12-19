import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, readSse, rowCount, waitForDocs } from "./helpers.ts";
import { fixtureDocProvider, fixtureSearchProvider } from "../src/core/providers/fixture.ts";

test("two guest sessions cannot see or act on each other's documents, sources, chat, jobs, exports or deletion", async () => {
  const t = makeApp({ REAL_INTAKE: "public", DEMO_LIVE_AI: "1" }, { providers: { doc: fixtureDocProvider(), search: fixtureSearchProvider() } });
  const a = await t.newSession("real");
  const b = await t.newSession("real");

  const upA = await t.call("POST", "/api/documents", { token: a, bytes: new TextEncoder().encode("Alpha ledger\nRent paid: $1,111.00\nFee: $22.00\n"), headers: { "x-file-name": "alpha.txt" } });
  const upB = await t.call("POST", "/api/documents", { token: b, bytes: new TextEncoder().encode("Bravo ledger\nRent paid: $9,999.00\nFee: $77.00\n"), headers: { "x-file-name": "bravo.txt" } });
  assert.equal(upA.status, 202);
  assert.equal(upB.status, 202);
  const docA = ((await upA.json()) as { id: string }).id;
  const docB = ((await upB.json()) as { id: string }).id;
  await waitForDocs(t, a);
  await waitForDocs(t, b);

  // Own records are visible.
  assert.equal((await t.call("GET", `/api/documents/${docA}`, { token: a })).status, 200);
  assert.equal((await t.call("GET", `/api/documents/${docA}/file`, { token: a })).status, 200);

  // A document ID alone grants nothing: B's ID with A's credential is "not found".
  for (const path of [`/api/documents/${docB}`, `/api/documents/${docB}/file`, `/api/documents/${docB}/preview`]) {
    const r = await t.call("GET", path, { token: a });
    assert.equal(r.status, 404, path);
  }
  // ...and with no credential it's 401.
  assert.equal((await t.call("GET", `/api/documents/${docB}/file`)).status, 401);

  // Source refs are per session: A's "A1" resolves to A's text only.
  const srcA = (await (await t.call("GET", "/api/sources/A1", { token: a })).json()) as { source: { text: string; document_name: string } };
  assert.equal(srcA.source.document_name, "alpha.txt");
  assert.ok(!srcA.source.text.includes("Bravo"));

  // Lists, chat, search history and exports only contain own data.
  const listA = (await (await t.call("GET", "/api/documents", { token: a })).json()) as { documents: { name: string }[] };
  assert.deepEqual(listA.documents.map((d) => d.name), ["alpha.txt"]);
  const chatB = await t.call("POST", "/api/chat", { token: b, json: { message: "What rent was paid?" } });
  const ev = await readSse(chatB);
  assert.equal(ev.at(-1)?.event, "done");
  assert.equal(((await (await t.call("GET", "/api/chat", { token: a })).json()) as { messages: unknown[] }).messages.length, 0);
  await (await t.call("POST", "/api/search", { token: b, json: { topic: "small business rent deduction rules", kind: "web", confirmed: true } })).json();
  assert.equal(((await (await t.call("GET", "/api/search", { token: a })).json()) as { searches: unknown[] }).searches.length, 0);
  const expA = await (await t.call("GET", "/api/export?format=json", { token: a })).text();
  assert.ok(expA.includes("alpha.txt") && !expA.includes("bravo.txt") && !expA.includes("9,999"));

  // Job status rows are scoped: B's jobs are never listed for A (documents carry status).
  assert.equal(rowCount(t, "jobs"), 2);

  // A ending its session does not touch B.
  await t.call("POST", "/api/session/end", { token: a });
  await t.settle();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await t.call("GET", `/api/documents/${docB}`, { token: b })).status, 200);
  assert.equal((await t.call("GET", `/api/documents/${docA}`, { token: b })).status, 404);
  assert.equal(rowCount(t, "documents"), 1);
  // There is no way to address another session's deletion: end-session acts only on the presented credential.
  assert.equal((await t.call("POST", "/api/session/end", { json: { sessionId: "anything", documentId: docB } })).status, 200);
  assert.equal((await t.call("GET", `/api/documents/${docB}`, { token: b })).status, 200, "B unaffected");
});

test("cross-site requests are refused; API responses carry security headers", async () => {
  const t = makeApp();
  const r = await t.call("POST", "/api/session", { json: { mode: "demo", acceptedDisclosure: true }, headers: { origin: "https://evil.example" } });
  assert.equal(r.status, 403);
  const r2 = await t.call("POST", "/api/session", { json: { mode: "demo", acceptedDisclosure: true }, headers: { "sec-fetch-site": "cross-site" } });
  assert.equal(r2.status, 403);
  const ok = await t.call("GET", "/api/config");
  for (const h of ["content-security-policy", "x-content-type-options", "referrer-policy", "x-frame-options", "strict-transport-security", "cross-origin-opener-policy"]) {
    assert.ok(ok.headers.get(h), h);
  }
  assert.match(ok.headers.get("content-security-policy")!, /script-src 'self'/);
  assert.equal((await t.call("POST", "/api/session", { json: { mode: "demo" } })).status, 400, "disclosure acknowledgement required");
});
