import type { Db } from "./types.ts";
import { HttpError } from "./types.ts";

export const DAY_MS = 86_400_000;

export function dayKey(now: number) {
  return new Date(now).toISOString().slice(0, 10);
}
export function endOfDay(now: number) {
  return Math.floor(now / DAY_MS) * DAY_MS + DAY_MS;
}

/**
 * Atomically add `amount` to a counter if the result stays within `limit`.
 * Returns true when consumed. Expired windows reset in the same statement.
 */
export async function consume(db: Db, bucket: string, key: string, limit: number, expiresAt: number, now: number, amount = 1): Promise<boolean> {
  if (amount > limit) return false;
  const r = await db
    .prepare(
      `INSERT INTO usage_counters (bucket, key, count, expires_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (bucket, key) DO UPDATE SET
         count = CASE WHEN usage_counters.expires_at <= ?5 THEN excluded.count ELSE usage_counters.count + excluded.count END,
         expires_at = CASE WHEN usage_counters.expires_at <= ?5 THEN excluded.expires_at ELSE usage_counters.expires_at END
       WHERE usage_counters.expires_at <= ?5 OR usage_counters.count + excluded.count <= ?6`,
    )
    .bind(bucket, key, amount, expiresAt, now, limit)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function peek(db: Db, bucket: string, key: string, now: number): Promise<number> {
  const row = await db
    .prepare("SELECT count FROM usage_counters WHERE bucket = ?1 AND key = ?2 AND expires_at > ?3")
    .bind(bucket, key, now)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** Adds to a counter without a limit (used to record spend after a provider call). */
export async function add(db: Db, bucket: string, key: string, amount: number, expiresAt: number, now: number) {
  await db
    .prepare(
      `INSERT INTO usage_counters (bucket, key, count, expires_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (bucket, key) DO UPDATE SET
         count = CASE WHEN usage_counters.expires_at <= ?5 THEN excluded.count ELSE usage_counters.count + excluded.count END,
         expires_at = CASE WHEN usage_counters.expires_at <= ?5 THEN excluded.expires_at ELSE usage_counters.expires_at END`,
    )
    .bind(bucket, key, Math.max(0, Math.round(amount)), expiresAt, now)
    .run();
}

export function quotaError(msg: string) {
  return new HttpError(429, "quota_exceeded", msg);
}

/**
 * Spending guard: refuses a provider call when today's estimated spend has
 * reached the cap. Overshoot is bounded by the calls already in flight.
 */
export async function assertBudget(db: Db, capMicroUsd: number, now: number) {
  const spent = await peek(db, "spend_micro_usd", dayKey(now), now);
  if (spent >= capMicroUsd) {
    throw new HttpError(503, "budget_reached", "TAXXY has reached today's AI usage budget. Live AI features are paused until tomorrow (UTC).");
  }
}

export async function recordSpend(
  db: Db,
  usage: { inTokens: number; outTokens: number; requests?: number },
  prices: { inPerM: number; outPerM: number; searchPerRequest: number },
  now: number,
) {
  const usd = (usage.inTokens / 1e6) * prices.inPerM + (usage.outTokens / 1e6) * prices.outPerM + (usage.requests ?? 0) * prices.searchPerRequest;
  await add(db, "spend_micro_usd", dayKey(now), usd * 1e6, endOfDay(now) + DAY_MS, now);
}
