// "Ask anything": live news and background, straight from the visitor's browser, no API key.
//
// Recent reporting: the GDELT DOC 2.0 API (free, no key, CORS-enabled; asks for at most one request
// every 5 seconds per client). Background: Wikipedia (clearly labelled, not news).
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
  recent: NewsArticle[];
  background: Background | null;
  windowDays: number;
  retrievedAt: number;
  /** Why the recent list is empty or partial, in plain words. */
  note: string | null;
}

const GDELT = "https://api.gdeltproject.org/api/v2/doc/doc";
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
      res = await fetchImpl(url, { cache: "no-store", signal, credentials: "omit", referrerPolicy: "no-referrer" });
    } catch (e) {
      if (signal.aborted) throw e;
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
  const [recent, background] = await Promise.all([gdelt(topic, fetchImpl, signal, onWait), wikipedia(topic, fetchImpl, signal)]);
  return {
    question,
    topic,
    recent,
    background,
    windowDays: WINDOW_DAYS,
    retrievedAt: now(),
    note: recent.length ? null : `No news articles about “${topic}” were found from the past ${WINDOW_DAYS} days. Try a different or broader topic.`,
  };
}
