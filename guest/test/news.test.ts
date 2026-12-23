// Unit tests for Ask anything (MOCKED network: these check request shape and parsing only;
// the real GDELT/Wikipedia check runs against the live site).
import { test } from "node:test";
import assert from "node:assert/strict";
import { topicOf, gdeltQuery, gdeltDate, askNews } from "../src/browser/news.ts";
import { Workspace } from "../src/browser/engine.ts";
import { builtinSamples } from "../src/core/samples.ts";

test("topic extraction and GDELT query", () => {
  assert.equal(topicOf("What's the latest news about Google?"), "Google");
  assert.equal(topicOf("any news on Federal Reserve rates today"), "Federal Reserve rates");
  assert.equal(gdeltQuery("Google"), "Google sourcelang:english");
  assert.equal(gdeltQuery("Federal Reserve rates"), '"Federal Reserve rates" sourcelang:english');
  assert.equal(gdeltDate("20261222T063000Z"), "2026-12-22T06:30:00Z");
  assert.equal(gdeltDate("junk"), null);
});

function fakeNet(gdeltBodies: { status: number; body: string }[]) {
  const urls: string[] = [];
  const f = (async (u: string) => {
    urls.push(u);
    if (u.startsWith("https://api.gdeltproject.org")) {
      const r = gdeltBodies.shift() ?? { status: 200, body: "{}" };
      return new Response(r.body, { status: r.status });
    }
    if (u.startsWith("https://hn.algolia.com/")) {
      const now = Math.floor(Date.now() / 1000);
      return Response.json({ hits: [
        { title: "Google ships a new model", url: "https://blog.google/x", created_at: new Date((now - 3600) * 1000).toISOString(), points: 120, objectID: "1" },
        { title: "Show HN: my Google clone", url: "https://x.example", created_at: new Date(now * 1000).toISOString(), points: 40, objectID: "2" },
        { title: "Unrelated story", url: "https://y.example", created_at: new Date(now * 1000).toISOString(), points: 400, objectID: "3" },
      ] });
    }
    if (u.includes("list=search")) return Response.json({ query: { search: [{ title: "Google" }] } });
    return Response.json({ type: "standard", title: "Google", extract: "Google LLC is an American technology company.", content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Google" } } });
  }) as unknown as typeof fetch;
  return { f, urls };
}

const articles = JSON.stringify({
  articles: [
    { url: "https://a.example/1", title: "Older story about Google", seendate: "20261220T100000Z", domain: "a.example", sourcecountry: "United States" },
    { url: "https://b.example/2", title: "Newest story about Google , with odd spacing", seendate: "20261222T063000Z", domain: "b.example" },
    { url: "https://c.example/3", title: "Newest story about Google, with odd spacing", seendate: "20261222T050000Z", domain: "c.example" },
    { url: "javascript:alert(1)", title: "bad link", seendate: "20261222T050000Z" },
  ],
});

test("news answer: recent articles newest first, deduped, safe links only, background labelled separately; no-store requests", async () => {
  const { f, urls } = fakeNet([{ status: 200, body: articles }]);
  const a = await askNews("What's the latest news about Google?", f, new AbortController().signal);
  assert.equal(a.topic, "Google");
  assert.deepEqual(a.recent.map((r) => r.url), ["https://b.example/2", "https://a.example/1"]);
  assert.equal(a.recent[0].title, "Newest story about Google, with odd spacing");
  assert.equal(a.recent[0].date, "2026-12-22T06:30:00Z");
  assert.equal(a.background?.url, "https://en.wikipedia.org/wiki/Google");
  assert.deepEqual(a.community.map((c) => c.url), ["https://blog.google/x"], "HN: only on-topic stories with an article link, no Show HN");
  assert.equal(a.community[0].discussion, "https://news.ycombinator.com/item?id=1");
  assert.deepEqual(a.status, { gdelt: "ok", hn: "ok" });
  const g = new URL(urls.find((u) => u.startsWith("https://api.gdeltproject.org"))!);
  assert.equal(g.searchParams.get("query"), "Google sourcelang:english");
  assert.equal(g.searchParams.get("timespan"), "7d");
});

test("news: empty results say so; a rate-limit reply is retried, then reported as busy", { timeout: 40000 }, async () => {
  const empty = await askNews("news about Zzyzzxq Corp", fakeNet([{ status: 200, body: "{}" }]).f, new AbortController().signal);
  assert.equal(empty.recent.length, 0);
  assert.match(empty.note ?? "", /No news about/);
  const busy = "Please limit requests to one every 5 seconds or contact kalev.leetaru5@gmail.com for larger queries.";
  // GDELT busy: the other live sources are still shown, with a plain note.
  const partial = await askNews("Google news", fakeNet([{ status: 429, body: busy }, { status: 429, body: busy }, { status: 429, body: busy }]).f, new AbortController().signal);
  assert.equal(partial.status.gdelt, "busy");
  assert.equal(partial.community.length, 1);
  assert.match(partial.note ?? "", /didn't answer in time/);
});

test("Ask anything never sends identifiers or document values", async () => {
  const { f, urls } = fakeNet([]);
  const w = new Workspace({ fetch: f, samples: builtinSamples(), now: Date.now });
  await w.addFile("acct.txt", new TextEncoder().encode("Account balance: $8,966.11\n"));
  for (let i = 0; i < 50 && w.docs[0].status !== "ready"; i++) await new Promise((r) => setTimeout(r, 5));
  const r1 = await w.askNews("news about account 4111 1111 1111 1111");
  const r2 = await w.askNews("why is my balance $8,966.11");
  assert.equal(r1.blocked, true);
  assert.equal(r2.blocked, true);
  assert.equal(urls.length, 0);
});
