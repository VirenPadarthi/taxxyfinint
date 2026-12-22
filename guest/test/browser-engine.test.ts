// In-browser engine (GitHub Pages edition), run under Node with a fake network.
// Verifies provider routing, request shapes, error mapping and wiping. Live Groq/Gemini calls are NOT made.

import { test } from "node:test";
import assert from "node:assert/strict";
import { Workspace } from "../src/browser/engine.ts";
import { toFriendly } from "../src/browser/errors.ts";
import { RelayWorkspace, toFriendly as relayFriendly } from "../src/browser/relay.ts";
import { builtinSamples } from "../src/core/samples.ts";
import { sample } from "./helpers.ts";

type Call = { url: string; body: Record<string, unknown>; headers: Record<string, string> };

function net(responder: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const c = { url: String(url), body: JSON.parse(String(init.body ?? "{}")), headers: init.headers as Record<string, string> };
    calls.push(c);
    return responder(c);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const groqJson = (obj: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(obj) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
const analysis = (ref: string, quote: string, value: string) => ({
  doc_type: "Statement",
  summary: "s",
  fields: [{ category: "totals", label: "Total", value, origin: "document", confidence: 0.9, source_ref: ref, quote, formula: null, note: null }],
  not_found: [],
  transcription: [],
});
const rws = (f: typeof fetch) => new RelayWorkspace({ fetch: f, samples: builtinSamples(), now: () => Date.UTC(2026, 11, 19) });
const ws = (f: typeof fetch) => new Workspace({ fetch: f, samples: builtinSamples(), now: () => Date.UTC(2026, 11, 19) });
const settle = async (w: Workspace) => {
  for (let i = 0; i < 100 && w.docs.some((d) => !["ready", "failed"].includes(d.status)); i++) await new Promise((r) => setTimeout(r, 5));
};

test("no keys: samples get labelled precomputed results; uploads are checked but refused with a 'needs Groq key' error", async () => {
  const { f, calls } = net(() => assert.fail("no network without keys"));
  const w = ws(f);
  await w.addSample("pnl-xlsx");
  await w.addFile("mine.csv", new TextEncoder().encode("Item,Amount\nRent,1200.00\n"));
  await settle(w);
  assert.equal(w.docs[0].status, "ready");
  assert.equal(w.docs[0].resultSource, "precomputed");
  assert.ok(w.docs[0].fields.every((x) => x.verification !== "quote_not_found"));
  assert.equal(w.docs[1].status, "failed");
  const fe = toFriendly(w.docs[1].error, "groq");
  assert.equal(fe.code, "needs_groq_key");
  assert.match(fe.title, /Groq key/);
  assert.equal(calls.length, 0);
});

test("routing: uploads go to Groq only (never Gemini, even with a Gemini key); samples use Gemini when set", async () => {
  const { f, calls } = net((c) => {
    if (c.url.includes("groq.com")) return groqJson(analysis("B1", "Rent=1200.00", "1200.00"));
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(analysis("A1", "Northwind Design Studio LLC", "Northwind Design Studio LLC")) }] } }] });
  });
  const w = ws(f);
  w.keys = { gemini: "gem-key", groq: "gsk-key" };
  await w.addSample("invoice-pdf");
  await w.addFile("mine.csv", new TextEncoder().encode("Item,Amount\nRent,1200.00\n"));
  await settle(w);
  const gem = calls.filter((c) => c.url.includes("googleapis"));
  const groq = calls.filter((c) => c.url.includes("groq.com"));
  assert.equal(gem.length, 1, "sample → Gemini");
  assert.equal(groq.length, 1, "upload → Groq");
  assert.ok(!JSON.stringify(gem[0].body).includes("1200.00") && !JSON.stringify(gem[0].body).includes("mine.csv"), "upload content never reaches Gemini");
  assert.equal(groq[0].headers.Authorization, "Bearer gsk-key");
  assert.equal(groq[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.deepEqual(groq[0].body.response_format, { type: "json_object" });
  assert.equal(w.docs[1].fields[0].verification, "found_in_parsed_text");
  assert.equal(w.docs[1].provider, "groq");

  // Chat: with an upload loaded, questions go to Groq even though a Gemini key exists.
  const { f: f2, calls: c2 } = net(
    () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Rent was 1200.00 [B1]."}}]}\n\ndata: [DONE]\n\n'));
            c.close();
          },
        }),
      ),
  );
  w["deps"].fetch = f2;
  let streamed = "";
  const m = await w.ask("What was rent?", (t) => (streamed += t));
  assert.equal(streamed, "Rent was 1200.00 [B1].");
  assert.deepEqual(m.citations, ["B1"]);
  assert.ok(c2[0].url.includes("groq.com"));
  assert.equal(c2[0].body.stream, true);
});

test("scanned PDF upload with Groq → clear 'scanned PDFs' error; images go to the vision model", async () => {
  const { f, calls } = net(() => groqJson({ ...analysis("B1", "TOTAL 64.18", "64.18"), transcription: [{ label: "Page 1", text: "TOTAL 64.18" }] }));
  const w = ws(f);
  w.keys.groq = "gsk";
  // A tiny valid PDF with no text layer.
  const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
  await w.addFile("scan.pdf", pdf);
  await w.addFile("receipt.png", sample("corner-market-receipt.png"));
  await settle(w);
  assert.equal(toFriendly(w.docs[0].error, "groq").code, "scanned_pdf_unsupported");
  assert.equal(w.docs[1].status, "ready");
  const body = calls[0].body as { model: string; messages: { content: unknown }[] };
  assert.equal(body.model, "qwen/qwen3.8-27b");
  assert.match(JSON.stringify(body.messages[1].content), /data:image\/png;base64,/);
  assert.equal(w.docs[1].fields[0].verification, "found_in_transcription");
});

test("provider failures become specific, actionable messages with the provider's own detail", async () => {
  const cases: [number, string, RegExp][] = [
    [401, "provider_auth", /rejected the API key/],
    [429, "provider_rate_limited", /free-tier limit/],
    [413, "provider_too_large", /Too much text/],
    [404, "provider_model_unavailable", /Model not available/],
    [503, "provider_unavailable", /having problems/],
  ];
  for (const [status, code, title] of cases) {
    const { f } = net(() => Response.json({ error: { message: `upstream says ${status}` } }, { status }));
    const w = ws(f);
    w.keys.groq = "gsk";
    await w.addFile("a.txt", new TextEncoder().encode("Total: $5.00\n"));
    await settle(w);
    const fe = toFriendly(w.docs[0].error, "groq");
    assert.equal(fe.code, code);
    assert.match(fe.title, title);
    assert.equal(fe.detail, `upstream says ${status}`);
    assert.match(fe.ref, /^[A-Z0-9]{6}$/);
  }
  // Network/CORS failure (fetch throws TypeError).
  const { f } = net(() => {
    throw new TypeError("Failed to fetch");
  });
  const w = ws(f);
  w.keys.groq = "gsk";
  await w.addFile("a.txt", new TextEncoder().encode("Total: $5.00\n"));
  await settle(w);
  const fe = toFriendly(w.docs[0].error, "groq");
  assert.equal(fe.code, "provider_network");
  assert.match(fe.message, /blocked the request|offline/);
  // Retry after fixing the cause.
  w["deps"].fetch = net(() => groqJson(analysis("A1", "Total: $5.00", "$5.00"))).f;
  w.retry(w.docs[0].id);
  await settle(w);
  assert.equal(w.docs[0].status, "ready");
  // Malformed model output.
  const bad = ws(net(() => Response.json({ choices: [{ message: { content: "not json at all" } }] })).f);
  bad.keys.groq = "gsk";
  await bad.addFile("a.txt", new TextEncoder().encode("Total: $5.00\n"));
  await settle(bad);
  assert.equal(toFriendly(bad.docs[0].error, "groq").code, "provider_bad_output");
});

test("web search: needs Groq; topic screened; only the topic is sent; results separated", async () => {
  const { f, calls } = net(() =>
    Response.json({
      choices: [
        {
          message: {
            content: "- Point one [IRS](https://www.irs.gov/a)",
            executed_tools: [{ search_results: { results: [{ title: "Mileage rates", url: "https://www.irs.gov/mileage", content: "Rates…", published_date: "2026-12-01T00:00:00Z" }] } }],
          },
        },
      ],
    }),
  );
  const w = ws(f);
  await w.addSample("invoice-pdf");
  await settle(w);
  await assert.rejects(w.search("small business mileage rules", "web"), (e: { code: string }) => e.code === "needs_groq_for_search");
  w.keys.groq = "gsk";
  const blocked = await w.search("Northwind Design Studio LLC lawsuit", "web");
  assert.equal(blocked.blocked, true);
  assert.equal(calls.length, 0);
  const ok = await w.search("small business mileage rules", "news");
  assert.equal(ok.blocked, false);
  if (!ok.blocked) {
    assert.deepEqual(ok.results.map((r) => [r.url, r.date]), [["https://www.irs.gov/mileage", "2026-12-01"], ["https://www.irs.gov/a", null]]);
  }
  const sent = JSON.stringify(calls[0].body);
  assert.ok(sent.includes("small business mileage rules") && !sent.includes("Northwind") && !sent.includes("3,344"));
  assert.equal((calls[0].body as { model: string }).model, "openai/gpt-oss-120b");
  assert.deepEqual((calls[0].body as { tools: unknown }).tools, [{ type: "browser_search" }]);
});

test("export works offline from memory; wipe aborts in-flight work and clears documents, chat, results and keys", async () => {
  let aborted = false;
  const { f } = net(
    (c) =>
      new Promise((_, rej) => {
        void c;
      }) as Promise<Response>,
  );
  const hanging = (async (_u: string, init: RequestInit) =>
    new Promise((_, rej) => init.signal!.addEventListener("abort", () => ((aborted = true), rej(new DOMException("aborted", "AbortError")))))) as unknown as typeof fetch;
  void f;
  const w = ws(hanging);
  await w.addSample("statement-csv");
  await settle(w);
  const csv = w.exportReport("csv");
  assert.match(csv.name, /^taxxy-report-\d{12}\.csv$/);
  assert.ok(String(csv.body).includes("Opening balance"));
  w.keys.groq = "gsk";
  const bytes = new TextEncoder().encode("Total: $5.00\n");
  await w.addFile("a.txt", bytes);
  await new Promise((r) => setTimeout(r, 20));
  w.wipe();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(aborted, "in-flight provider request aborted");
  assert.deepEqual([w.docs.length, w.chat.length, w.searches.length, w.keys.groq, w.keys.gemini], [0, 0, 0, "", ""]);
  assert.ok(bytes.every((b) => b === 0), "file buffer zeroed");
  assert.throws(() => w.exportReport("csv"), /nothing_to_export/);
});

const RELAY = "https://taxxy.example.lovable.app/api/guest-ai";

test("shared connection: with no key, uploads, chat and questions go to the relay with no credentials; samples stay precomputed", async () => {
  const { f, calls } = net((c) =>
    c.body.tools
      ? Response.json({ choices: [{ message: { content: "Google announced X. [Reuters](https://www.reuters.com/a)", executed_tools: [{ search_results: { results: [{ title: "Google news", url: "https://news.example/g", content: "snippet", published_date: "2026-12-20" }] } }] } }] })
      : groqJson(analysis("A1", "Total: $5.00", "$5.00")),
  );
  const w = rws(f);
  w.relayUrl = RELAY;
  assert.equal(w.groqVia(), "relay");
  await w.addSample("invoice-pdf");
  await settle(w);
  assert.equal(w.docs[0].resultSource, "precomputed");
  assert.equal(calls.length, 0, "samples don't spend the shared quota");
  await w.addFile("a.txt", new TextEncoder().encode("Total: $5.00\n"));
  await settle(w);
  assert.equal(w.docs[1].status, "ready");
  assert.equal(calls[0].url, RELAY);
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(w.providerOf(w.docs[1]), "relay");
  const out = await w.search("What's the latest news on Google?", "ask");
  assert.equal(out.blocked, false);
  if (!out.blocked) {
    assert.match(out.summary, /Google announced X/);
    assert.deepEqual(out.results.map((r) => r.url).sort(), ["https://news.example/g", "https://www.reuters.com/a"]);
  }
  const last = calls[calls.length - 1];
  assert.equal(last.url, RELAY);
  assert.match(String((last.body.messages as { content: string }[])[0].content), /Question: What's the latest news on Google\?/);
});

test("a personal Groq key always bypasses the relay", async () => {
  const { f, calls } = net(() => groqJson(analysis("A1", "Total: $5.00", "$5.00")));
  const w = rws(f);
  w.relayUrl = RELAY;
  w.keys.groq = "gsk-own";
  await w.addFile("a.txt", new TextEncoder().encode("Total: $5.00\n"));
  await settle(w);
  assert.equal(calls[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(calls[0].headers.Authorization, "Bearer gsk-own");
});

test("general questions: amounts are allowed, identifiers and document values are not; relay errors read as TAXXY's, not the visitor's key", async () => {
  const { f, calls } = net(() => Response.json({ error: { message: "busy" } }, { status: 429 }));
  const w = rws(f);
  w.relayUrl = RELAY;
  const blocked = await w.search("is account 4111 1111 1111 1111 safe", "ask");
  assert.equal(blocked.blocked, true);
  assert.equal(calls.length, 0);
  await assert.rejects(w.search("Do I owe tax on a $600 side gig?", "ask"), (e) => {
    const fe = relayFriendly(e, w.groqLabel());
    assert.equal(fe.code, "provider_rate_limited");
    assert.match(fe.title, /TAXXY is busy/);
    assert.equal(fe.retryable, true);
    return true;
  });
  assert.equal(calls.length, 1);
  assert.match(relayFriendly(Object.assign(new (await import("../src/core/providers/types.ts")).ProviderError("provider_auth", false, false, 503)), "relay").message, /isn't anything you did/);
  // Without a relay or key, questions explain what's needed.
  const none = ws(f);
  await assert.rejects(none.search("news on Google", "ask"), (e) => toFriendly(e).code === "needs_groq_for_search");
});

test("the base engine (GitHub Pages) has no relay: without a key, uploads, chat and search need the visitor's key", async () => {
  const { f, calls } = net(() => groqJson(analysis("A1", "Total: $5.00", "$5.00")));
  const w = ws(f) as Workspace & { relayUrl?: string };
  assert.equal("relayUrl" in w, false);
  assert.equal(w.groqVia(), "");
  await w.addFile("a.txt", new TextEncoder().encode("Total: $5.00\n"));
  await settle(w);
  assert.equal(toFriendly(w.docs[0].error, w.groqLabel()).code, "needs_groq_key");
  await assert.rejects(w.search("news on Google", "ask"), (e) => toFriendly(e).code === "needs_groq_for_search");
  assert.equal(calls.length, 0);
});
