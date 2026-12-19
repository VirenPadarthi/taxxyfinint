// Explicit, user-confirmed web search and topic news.
// Only the confirmed topic string leaves TAXXY; it is screened for document values and identifiers first.

import type { Config } from "./config.ts";
import { HttpError, type Deps } from "./types.ts";
import type { SessionRow } from "./session.ts";
import { searchProviderFor } from "./providers/index.ts";
import type { WebResult } from "./providers/types.ts";
import { assertBudget, consume, dayKey, endOfDay, quotaError, recordSpend } from "./quota.ts";
import { cleanText, newId, normalizeForMatch } from "./util.ts";
import { decRows, vaultFor } from "./vault.ts";

export const IDENTIFIER_PATTERNS: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, "an email address"],
  [/\b\d{3}-\d{2}-\d{4}\b/, "something that looks like a Social Security number"],
  [/\b\d{2}-\d{7}\b/, "something that looks like an EIN"],
  [/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/, "something that looks like an IBAN"],
  [/(?:\d[ -]?){6,}/, "a long number (account, card, phone or reference numbers)"],
  [/[$€£]\s?\d/, "a money amount"],
];

export async function screenTopic(deps: Deps, sessionId: string, topic: string): Promise<string[]> {
  const reasons: string[] = [];
  for (const [re, what] of IDENTIFIER_PATTERNS) if (re.test(topic)) reasons.push(`It contains ${what}.`);
  const t = normalizeForMatch(topic);
  const values = await deps.db
    .prepare("SELECT value FROM fields WHERE session_id = ?1 AND origin = 'document'")
    .bind(sessionId)
    .all<{ value: string }>();
  const names = await deps.db.prepare("SELECT name FROM documents WHERE session_id = ?1").bind(sessionId).all<{ name: string }>();
  const vault = vaultFor(deps.store, sessionId);
  const vals = await decRows(vault, values.results, ["value"]);
  const nms = await decRows(vault, names.results, ["name"]);
  const candidates = [...vals.map((v) => v.value), ...nms.map((n) => n.name.replace(/\.[a-z0-9]+$/i, ""))];
  for (const raw of candidates) {
    const v = normalizeForMatch(raw);
    if (v.replace(/[^a-z0-9]/g, "").length < 4) continue;
    if (/^(19|20)\d{2}$/.test(v)) continue; // years are fine in topics
    if (t.includes(v)) {
      reasons.push("It contains a value copied from your document. Describe the topic in general terms instead.");
      break;
    }
  }
  return reasons;
}

function safeUrl(u: string): string | null {
  try {
    const url = new URL(u);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return null;
  }
}

export async function handleSearch(deps: Deps, cfg: Config, session: SessionRow, body: { topic?: unknown; kind?: unknown; confirmed?: unknown }) {
  const topic = cleanText(body.topic, 200).replace(/\s+/g, " ").trim();
  const kind = body.kind === "news" ? "news" : "web";
  if (body.confirmed !== true) throw new HttpError(400, "not_confirmed", "Confirm the search topic before sending it.");
  if (topic.length < 3 || topic.length > 120) throw new HttpError(400, "bad_topic", "Use a topic between 3 and 120 characters.");
  const reasons = await screenTopic(deps, session.id, topic);
  if (reasons.length) {
    return { blocked: true as const, reasons };
  }
  const provider = searchProviderFor(cfg, deps);
  if (!provider || cfg.providersPaused) throw new HttpError(503, "search_off", "Live web search is not available right now.");
  const used = await deps.db.prepare("SELECT COUNT(*) AS n FROM web_results WHERE session_id = ?1").bind(session.id).first<{ n: number }>();
  if ((used?.n ?? 0) >= cfg.perSession.searches) throw quotaError(`This session has reached its limit of ${cfg.perSession.searches} searches.`);
  const now = deps.now();
  await assertBudget(deps.db, cfg.global.providerBudgetMicroUsdPerDay, now);
  if (!(await consume(deps.db, "search_calls", dayKey(now), cfg.global.searchCallsPerDay, endOfDay(now), now))) {
    throw quotaError("Today's web search quota is used up.");
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30_000);
  let results: WebResult[];
  try {
    const out = await provider.search({ topic, kind, signal: ac.signal });
    await recordSpend(deps.db, out.usage, cfg.prices, deps.now());
    results = out.results
      .map((r) => {
        const url = safeUrl(r.url);
        if (!url) return null;
        return {
          title: cleanText(r.title, 200),
          url,
          snippet: cleanText(r.snippet, 700),
          date: r.date && /^\d{4}-\d{2}-\d{2}/.test(r.date) ? r.date.slice(0, 10) : null,
          source: new URL(url).hostname,
        };
      })
      .filter((r): r is WebResult => r !== null);
  } catch {
    throw new HttpError(502, "search_failed", "The web search could not be completed. Please try again.");
  } finally {
    clearTimeout(timer);
  }
  const id = newId("web");
  await deps.db
    .prepare(
      `INSERT INTO web_results (id, session_id, topic, kind, provider, results, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?2 AND status = 'active')`,
    )
    .bind(id, session.id, await vaultFor(deps.store, session.id).enc(topic), kind, provider.label, await vaultFor(deps.store, session.id).enc(JSON.stringify(results)), deps.now())
    .run();
  return { blocked: false as const, id, topic, kind, provider: provider.label, results, retrievedAt: deps.now() };
}

export async function searchHistory(deps: Deps, sessionId: string) {
  const rows = await deps.db
    .prepare("SELECT id, topic, kind, provider, results, created_at FROM web_results WHERE session_id = ?1 ORDER BY created_at")
    .bind(sessionId)
    .all<{ id: string; topic: string; kind: string; provider: string; results: string; created_at: number }>();
  const dec = await decRows(vaultFor(deps.store, sessionId), rows.results, ["topic", "results"]);
  return dec.map((r) => ({ ...r, results: JSON.parse(r.results) as WebResult[] }));
}
