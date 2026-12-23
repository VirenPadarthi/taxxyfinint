// "Ask anything": live news and background, straight from the visitor's browser, no API key.
//
// Live sources, queried in parallel and labelled separately (all free, no key, browser-accessible):
//   - GDELT DOC 2.0 API: global news index (asks for at most one request every 5 s per client and
//     often answers 429 or slowly, so it has a time limit and retries).
//   - Hacker News search (Algolia): recent stories people shared, mostly tech and business.
//   - Wikipedia: background, clearly labelled as not news.
// Only the topic words of the question are sent. Nothing from uploaded documents is ever included,
// and the question is screened for identifiers first.

import { HttpError } from "../core/types.ts";

export interface NewsArticle {
  title: string;
  url: string;
  domain: string;
  /** ISO time GDELT first saw the article, or null. */
  date: string | null;
  country: string | null;
}
export interface Background {
  title: string;
  extract: string;
  url: string;
}
export interface NewsAnswer {
  question: string;
  topic: string;
  /** News articles from the GDELT index. */
  recent: NewsArticle[];
  /** Stories shared on Hacker News in the same window (with their points). */
  community: (NewsArticle & { points: number; discussion: string })[];
  /** Which sources answered. */
  status: { gdelt: "ok" | "busy" | "unreachable" | "error"; hn: "ok" | "unreachable" | "error" };
  background: Background | null;
  windowDays: number;
  retrievedAt: number;
  /** Why the recent list is empty or partial, in plain words. */
  note: string | null;
}

const GDELT = "https://api.gdeltproject.org/api/v2/doc/doc";
const HN = "https://hn.algolia.com/api/v1/search";
const ATTEMPT_MS = 18_000;
const WIKI = "https://en.wikipedia.org";
const WINDOW_DAYS = 7;
const MIN_GAP_MS = 5500;
let lastGdelt = 0;

const FILLER =
  /\b(what'?s|what is|whats|what are|tell me|give me|show me|any|the|latest|recent|newest|current|currently|today'?s?|this week|news|headlines?|updates?|stories|story|happening|going on|on|about|regarding|for|with|in|is|are|there|new|me|please|anything)\b/gi;

/** "What's the latest news about Google?" -> "Google". */
export function topicOf(question: string): string {
  const t = question
    .replace(/[’‘]/g, "'")
    .replace(FILLER, " ")
    .replace(/[?!.,;:"“”'()[\]]/g, " ")
    .replace(FILLER, " ")
    .replace(/\s+/g, " ")
    .trim();
  return t.slice(0, 100);
}

/** GDELT rejects keywords under 3 characters; multi-word topics are searched as a phrase. */
export function gdeltQuery(topic: string): string {
  const words = topic.split(" ").filter(Boolean);
  const q = words.length > 1 && words.length <= 4 ? `"${words.join(" ")}"` : words.filter((w) => w.length >= 3).join(" ");
  if (!q || (!q.startsWith('"') && q.length < 3)) throw new HttpError(400, "bad_topic", "Ask about a specific company, person or topic (at least 3 letters).");
  return `${q} sourcelang:english`;
}

/** "20261222T063000Z" -> "2026-12-22T06:30:00Z". */
export function gdeltDate(s: unknown): string | null {
  const m = typeof s === "string" ? /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s) : null;
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

/** The caller's signal plus a time limit (works in browsers without AbortSignal.any). */
function withTimeout(signal: AbortSignal, ms: number): AbortSignal {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(new DOMException("timeout", "TimeoutError")), ms);
  const stop = () => (clearTimeout(t), ac.abort(signal.reason));
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  return ac.signal;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

async function gdelt(topic: string, fetchImpl: typeof fetch, signal: AbortSignal, onWait: (m: string) => void): Promise<NewsArticle[]> {
  const url = `${GDELT}?${new URLSearchParams({ query: gdeltQuery(topic), mode: "artlist", format: "json", maxrecords: "40", timespan: `${WINDOW_DAYS}d`, sort: "hybridrel" })}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = lastGdelt + MIN_GAP_MS - Date.now();
    if (wait > 0) {
      onWait("Waiting a few seconds (the news service allows one search every 5 seconds)…");
      await sleep(wait, signal);
    }
    lastGdelt = Date.now();
    let res: Response;
    try {
      res = await fetchImpl(url, { cache: "no-store", signal: withTimeout(signal, ATTEMPT_MS), credentials: "omit", referrerPolicy: "no-referrer" });
    } catch (e) {
      if (signal.aborted) throw e;
      // GDELT drops or stalls connections when busy (its rate-limit replies can also lack CORS headers,
      // which the browser reports as a network error). Try again once, then give up.
      if (attempt < 1) {
        onWait("The news index is slow to answer; trying again…");
        continue;
      }
      throw new HttpError(503, "news_unreachable", "Couldn't reach the news service. Check your connection and try again.");
    }
    const text = await res.text();
    if (res.status === 429 || /limit requests to one every/i.test(text)) {
      onWait("The news service is busy; trying again…");
      lastGdelt = Date.now() + 1000 * attempt;
      continue;
    }
    if (!res.ok) throw new HttpError(503, "news_unavailable", `The news service didn't answer (status ${res.status}). Try again in a minute.`);
    if (/keyword that was too short|too short|too common/i.test(text)) throw new HttpError(400, "bad_topic", "Try a more specific topic (at least 3 letters, not just common words).");
    let data: { articles?: Record<string, unknown>[] };
    try {
      data = text.trim() ? (JSON.parse(text) as { articles?: Record<string, unknown>[] }) : {};
    } catch {
      throw new HttpError(503, "news_unavailable", "The news service sent back something TAXXY couldn't read. Try again in a minute.");
    }
    const seen = new Set<string>();
    const out: NewsArticle[] = [];
    for (const a of data.articles ?? []) {
      const url = typeof a["url"] === "string" ? a["url"] : "";
      const title = typeof a["title"] === "string" ? a["title"].replace(/\s+([,.:;!?])/g, "$1").replace(/\s{2,}/g, " ").trim() : "";
      if (!/^https?:\/\//.test(url) || !title) continue;
      const key = title.toLowerCase().replace(/[^a-z0-9]+/g, " ").slice(0, 70);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ title: title.slice(0, 200), url, domain: typeof a["domain"] === "string" ? a["domain"] : new URL(url).hostname, date: gdeltDate(a["seendate"]), country: typeof a["sourcecountry"] === "string" && a["sourcecountry"] ? a["sourcecountry"] : null });
    }
    return out
      .sort((x, y) => (y.date ?? "").localeCompare(x.date ?? ""))
      .slice(0, 10);
  }
  throw new HttpError(429, "news_busy", "The free news service is busy right now. Wait about 10 seconds and press Retry.");
}

/** Recent Hacker News stories about the topic (with a link to the article), newest first. */
async function hackerNews(topic: string, fetchImpl: typeof fetch, signal: AbortSignal, nowMs: number): Promise<NewsAnswer["community"]> {
  const since = Math.floor(nowMs / 1000) - WINDOW_DAYS * 86400;
  const res = await fetchImpl(
    `${HN}?${new URLSearchParams({ query: topic, tags: "story", numericFilters: `created_at_i>${since},points>=15`, hitsPerPage: "30" })}`,
    { cache: "no-store", signal: withTimeout(signal, ATTEMPT_MS), credentials: "omit", referrerPolicy: "no-referrer" },
  );
  if (!res.ok) throw new HttpError(503, "news_unavailable", "Hacker News search didn't answer.");
  const data = (await res.json()) as { hits?: Record<string, unknown>[] };
  const words = topic.toLowerCase().split(" ").filter((w) => w.length >= 2);
  const out: NewsAnswer["community"] = [];
  for (const h of data.hits ?? []) {
    const url = typeof h["url"] === "string" ? h["url"] : "";
    const title = typeof h["title"] === "string" ? h["title"].trim() : "";
    // Only stories that link to an article and actually name the topic in the title.
    if (!/^https?:\/\//.test(url) || !title || !words.every((w) => title.toLowerCase().includes(w))) continue;
    if (/^(show|ask|launch|tell) hn\b/i.test(title)) continue;
    let domain = "";
    try {
      domain = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    out.push({
      title: title.slice(0, 200),
      url,
      domain,
      date: typeof h["created_at"] === "string" ? h["created_at"] : null,
      country: null,
      points: typeof h["points"] === "number" ? h["points"] : 0,
      discussion: `https://news.ycombinator.com/item?id=${String(h["objectID"] ?? "")}`,
    });
  }
  return out.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")).slice(0, 8);
}

async function wikipedia(topic: string, fetchImpl: typeof fetch, signal: AbortSignal): Promise<Background | null> {
  try {
    const s = await fetchImpl(`${WIKI}/w/api.php?${new URLSearchParams({ action: "query", list: "search", srsearch: topic, srlimit: "1", format: "json", origin: "*" })}`, { cache: "no-store", signal, credentials: "omit" });
    const title = ((await s.json()) as { query?: { search?: { title?: string }[] } }).query?.search?.[0]?.title;
    if (!title) return null;
    const r = await fetchImpl(`${WIKI}/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`, { cache: "no-store", signal, credentials: "omit" });
    if (!r.ok) return null;
    const d = (await r.json()) as { type?: string; title?: string; extract?: string; content_urls?: { desktop?: { page?: string } } };
    const url = d.content_urls?.desktop?.page;
    if (!d.extract || !url || d.type === "disambiguation") return null;
    return { title: d.title ?? title, extract: d.extract.slice(0, 700), url };
  } catch {
    return null; // background is optional
  }
}

export async function askNews(
  question: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  onWait: (m: string) => void = () => {},
  now: () => number = Date.now,
): Promise<NewsAnswer> {
  const topic = topicOf(question);
  if (topic.length < 2) throw new HttpError(400, "bad_topic", "Ask about a specific company, person or topic, for example “What's the latest news about Google?”.");
  const [g, h, background] = await Promise.all([
    gdelt(topic, fetchImpl, signal, onWait).then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => {
        if (signal.aborted) throw e;
        return { ok: false as const, e };
      },
    ),
    hackerNews(topic, fetchImpl, signal, now()).then(
      (v) => ({ ok: true as const, v }),
      () => ({ ok: false as const, e: null }),
    ),
    wikipedia(topic, fetchImpl, signal),
  ]);
  if (!g.ok && (g.e as HttpError)?.code === "bad_topic") throw g.e;
  if (!g.ok && !h.ok) throw g.e; // nothing live answered: report GDELT's (more specific) error
  const recent = g.ok ? g.v : [];
  const community = h.ok ? h.v : [];
  const gStatus = g.ok ? "ok" : (g.e as HttpError)?.code === "news_busy" ? "busy" : (g.e as HttpError)?.code === "news_unreachable" ? "unreachable" : "error";
  let note: string | null = null;
  if (!g.ok) note = "The GDELT news index didn't answer in time (it limits free use and is sometimes busy), so only the other live sources are shown. Press Ask again in a few seconds for the full news list.";
  else if (!recent.length && !community.length) note = `No news about “${topic}” was found from the past ${WINDOW_DAYS} days. Try a different or broader topic.`;
  else if (!recent.length) note = `The news index had no articles about “${topic}” from the past ${WINDOW_DAYS} days.`;
  return {
    question,
    topic,
    recent,
    community,
    status: { gdelt: gStatus, hn: h.ok ? "ok" : "unreachable" },
    background,
    windowDays: WINDOW_DAYS,
    retrievedAt: now(),
    note,
  };
}
