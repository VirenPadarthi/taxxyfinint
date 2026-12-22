// Tests for the Groq relay that lives in the Lovable app (src/lib/guest-relay.server.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleGuestRelay, resetRelayLimitsForTests, RELAY_DEFAULTS } from "../../src/lib/guest-relay.server.ts";

const ORIGIN = "https://virenpadarthi.github.io";
const KEY = "gsk_relay_secret_test";

function req(body: unknown, opts: { origin?: string | null; method?: string; ip?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "cf-connecting-ip": opts.ip ?? "1.2.3.4" };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  return new Request("https://example.lovable.app/api/guest-ai", {
    method: opts.method ?? "POST",
    headers,
    body: opts.method === "OPTIONS" ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

const good = { model: "openai/gpt-oss-120b", messages: [{ role: "user", content: "hi" }], stream: true, temperature: 3, max_completion_tokens: 999999, user: "x", seed: 7 };

function upstream(status = 200, body = "data: {}\n\n") {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

test("forwards a clean request with the server key and passes the stream back", async () => {
  resetRelayLimitsForTests();
  const u = upstream();
  const res = await handleGuestRelay(req(good), { GROQ_API_KEY: KEY }, u.f);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(await res.text(), "data: {}\n\n");
  assert.equal(u.calls.length, 1);
  assert.equal(u.calls[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal((u.calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${KEY}`);
  const sent = JSON.parse(String(u.calls[0].init.body));
  assert.deepEqual(Object.keys(sent).sort(), ["max_completion_tokens", "messages", "model", "stream", "temperature"]);
  assert.equal(sent.temperature, 1);
  assert.equal(sent.max_completion_tokens, RELAY_DEFAULTS.maxCompletionTokens);
});

test("refuses other origins, missing origin, wrong methods and unknown models", async () => {
  resetRelayLimitsForTests();
  const u = upstream();
  assert.equal((await handleGuestRelay(req(good, { origin: "https://evil.example" }), { GROQ_API_KEY: KEY }, u.f)).status, 403);
  assert.equal((await handleGuestRelay(req(good, { origin: null }), { GROQ_API_KEY: KEY }, u.f)).status, 403);
  assert.equal((await handleGuestRelay(new Request("https://x/api/guest-ai", { headers: { origin: ORIGIN } }), { GROQ_API_KEY: KEY }, u.f)).status, 405);
  const bad = await handleGuestRelay(req({ ...good, model: "llama-expensive" }), { GROQ_API_KEY: KEY }, u.f);
  assert.equal(bad.status, 400);
  const img = await handleGuestRelay(req({ ...good, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://tracker.example/x.png" } }] }] }), { GROQ_API_KEY: KEY }, u.f);
  assert.equal(img.status, 400);
  assert.equal(u.calls.length, 0);
});

test("preflight succeeds only for the allowed origin", async () => {
  const ok = await handleGuestRelay(req(null, { method: "OPTIONS" }), {});
  assert.equal(ok.status, 204);
  assert.match(ok.headers.get("access-control-allow-methods") ?? "", /POST/);
  const no = await handleGuestRelay(req(null, { method: "OPTIONS", origin: "https://evil.example" }), {});
  assert.equal(no.status, 403);
  assert.equal(no.headers.get("access-control-allow-origin"), null);
});

test("explains a missing key, never leaks it, and hides upstream auth failures", async () => {
  resetRelayLimitsForTests();
  const none = await handleGuestRelay(req(good), {}, upstream().f);
  assert.equal(none.status, 503);
  assert.equal(((await none.json()) as { error: { code: string } }).error.code, "relay_not_configured");
  const denied = await handleGuestRelay(req(good), { GROQ_API_KEY: KEY }, upstream(401, '{"error":{"message":"Invalid API Key"}}').f);
  assert.equal(denied.status, 503);
  assert.doesNotMatch(await denied.text(), new RegExp(KEY));
});

test("caps body size and per-visitor rate", async () => {
  resetRelayLimitsForTests();
  const huge = await handleGuestRelay(req({ ...good, messages: [{ role: "user", content: "x".repeat(RELAY_DEFAULTS.maxBodyBytes + 10) }] }), { GROQ_API_KEY: KEY }, upstream().f);
  assert.equal(huge.status, 413);
  resetRelayLimitsForTests();
  let last = 0;
  for (let i = 0; i <= RELAY_DEFAULTS.perVisitor.requests; i++) last = (await handleGuestRelay(req(good, { ip: "9.9.9.9" }), { GROQ_API_KEY: KEY }, upstream().f)).status;
  assert.equal(last, 429);
  // A different visitor is unaffected.
  assert.equal((await handleGuestRelay(req(good, { ip: "8.8.8.8" }), { GROQ_API_KEY: KEY }, upstream().f)).status, 200);
});

test("the TAXXY site itself (same origin as the relay) is always allowed", async () => {
  resetRelayLimitsForTests();
  const u = upstream();
  const r = new Request("https://taxxyfinint.lovable.app/api/guest-ai", {
    method: "POST",
    headers: { "Content-Type": "application/json", origin: "https://taxxyfinint.lovable.app" },
    body: JSON.stringify(good),
  });
  const res = await handleGuestRelay(r, { GROQ_API_KEY: KEY }, u.f);
  assert.equal(res.status, 200);
  assert.equal(u.calls.length, 1);
  // A look-alike origin is not.
  const fake = new Request("https://taxxyfinint.lovable.app/api/guest-ai", { method: "POST", headers: { origin: "https://taxxyfinint-lovable.app.evil.example" }, body: JSON.stringify(good) });
  assert.equal((await handleGuestRelay(fake, { GROQ_API_KEY: KEY }, u.f)).status, 403);
});

test("web search: only the browser_search tool on the GPT-OSS model is forwarded", async () => {
  resetRelayLimitsForTests();
  const u = upstream();
  const search = { ...good, tools: [{ type: "browser_search" }], tool_choice: "required", reasoning_effort: "low" };
  assert.equal((await handleGuestRelay(req(search), { GROQ_API_KEY: KEY }, u.f)).status, 200);
  const sent = JSON.parse(String(u.calls[0].init.body));
  assert.deepEqual(sent.tools, [{ type: "browser_search" }]);
  assert.equal(sent.tool_choice, "required");
  assert.equal(sent.reasoning_effort, "low");
  const other = { ...good, tools: [{ type: "function", function: { name: "x" } }] };
  assert.equal((await handleGuestRelay(req(other), { GROQ_API_KEY: KEY }, u.f)).status, 400);
  const wrongModel = { ...search, model: "qwen/qwen3.8-27b" };
  assert.equal((await handleGuestRelay(req(wrongModel), { GROQ_API_KEY: KEY }, u.f)).status, 400);
  assert.equal(u.calls.length, 1);
});

test("browser-search answers: citation markers stripped, sources taken from tool output", async () => {
  const { groqProvider, DEFAULT_GROQ_MODELS } = await import("../src/browser/groq.ts");
  const f = (async () =>
    Response.json({
      choices: [{ message: { content: "Alphabet shares rose 2%.【1†L3-L5】 See https://www.reuters.com/tech/alphabet.", executed_tools: [{ output: "【0†Google unveils new AI features†www.theverge.com】\nURL: https://www.theverge.com/google-ai\nSome text" }] } }],
    })) as unknown as typeof fetch;
  const p = groqProvider("", DEFAULT_GROQ_MODELS, f, "https://relay.test/api/guest-ai");
  const out = (await p.search({ topic: "news on Google", kind: "ask", signal: new AbortController().signal })) as unknown as { summary: string; results: { url: string; title: string }[] };
  assert.equal(out.summary, "Alphabet shares rose 2%. See https://www.reuters.com/tech/alphabet.");
  assert.deepEqual(out.results.map((r) => r.url), ["https://www.theverge.com/google-ai", "https://www.reuters.com/tech/alphabet"]);
  assert.equal(out.results[0].title, "Google unveils new AI features");
});
