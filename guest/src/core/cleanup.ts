// Deletion of everything a session stored, retryable and idempotent.
//
// Order matters: the session is already non-active (so no guarded write can
// land), jobs are cancelled, storage objects are deleted, rows are deleted,
// storage is re-listed. The session row then stays as a small tombstone (no
// credential, no content) until a final storage re-sweep after a grace period
// catches any upload that was mid-flight when the session ended.

import type { Config } from "./config.ts";
import type { BlobStore, Deps } from "./types.ts";
import { expireDueSessions } from "./session.ts";
import { recoverJobs } from "./jobs.ts";
import { shredSessionKey } from "./vault.ts";

export const storagePrefix = (sessionId: string) => `s/${sessionId}/`;

async function deletePrefix(store: BlobStore, prefix: string): Promise<number> {
  let deleted = 0;
  for (let guard = 0; guard < 100; guard++) {
    const page = await store.list({ prefix, limit: 1000 });
    if (page.objects.length === 0) return deleted;
    await store.delete(page.objects.map((o) => o.key));
    deleted += page.objects.length;
  }
  throw new Error("delete_prefix_incomplete");
}

const CHILD_TABLES = ["chat_messages", "web_results", "fields", "gaps", "sources", "jobs", "documents"];

export async function cleanupSession(deps: Deps, cfg: Config, sessionId: string): Promise<"deleted" | "purged" | "skipped"> {
  const now = deps.now();
  const row = await deps.db
    .prepare("SELECT status, purge_after FROM sessions WHERE id = ?1")
    .bind(sessionId)
    .first<{ status: string; purge_after: number | null }>();
  if (!row || row.status === "active") return "skipped";
  try {
    if (row.status === "deleted") {
      if ((row.purge_after ?? 0) > now) return "skipped";
      await deletePrefix(deps.store, storagePrefix(sessionId));
      await deps.db.batch(CHILD_TABLES.map((t) => deps.db.prepare(`DELETE FROM ${t} WHERE session_id = ?1`).bind(sessionId)));
      const left = await deps.store.list({ prefix: storagePrefix(sessionId), limit: 1 });
      if (left.objects.length) throw new Error("objects_remain");
      await deps.db.prepare("DELETE FROM sessions WHERE id = ?1 AND status = 'deleted'").bind(sessionId).run();
      deps.log.event("session_purged");
      return "purged";
    }
    await deps.db.prepare("UPDATE sessions SET status = 'deleting' WHERE id = ?1 AND status IN ('revoked','expired')").bind(sessionId).run();
    await deps.db
      .prepare("UPDATE jobs SET status = 'cancelled', lease_owner = NULL, updated_at = ?2 WHERE session_id = ?1 AND status IN ('queued','running')")
      .bind(sessionId, now)
      .run();
    // Destroy the encryption key first: any copy of this session's rows (including D1 point-in-time history) becomes unreadable.
    await shredSessionKey(deps.store, sessionId);
    const objects = await deletePrefix(deps.store, storagePrefix(sessionId));
    await deps.db.batch(CHILD_TABLES.map((t) => deps.db.prepare(`DELETE FROM ${t} WHERE session_id = ?1`).bind(sessionId)));
    const left = await deps.store.list({ prefix: storagePrefix(sessionId), limit: 1 });
    if (left.objects.length) throw new Error("objects_remain");
    await deps.db
      .prepare("UPDATE sessions SET status = 'deleted', purge_after = ?2, cleanup_next_at = ?2, cleanup_attempts = 0 WHERE id = ?1")
      .bind(sessionId, now + cfg.purgeGraceMs)
      .run();
    deps.log.event("session_data_deleted", { objects });
    return "deleted";
  } catch {
    const attempts = await deps.db
      .prepare("UPDATE sessions SET cleanup_attempts = cleanup_attempts + 1 WHERE id = ?1 RETURNING cleanup_attempts")
      .bind(sessionId)
      .first<{ cleanup_attempts: number }>();
    const n = attempts?.cleanup_attempts ?? 1;
    const backoff = Math.min(15 * 60_000, 30_000 * 2 ** Math.min(n - 1, 5));
    await deps.db.prepare("UPDATE sessions SET cleanup_next_at = ?2 WHERE id = ?1").bind(sessionId, now + backoff).run();
    deps.log.event("session_cleanup_retry", { attempt: n });
    return "skipped";
  }
}

export interface SweepStats {
  expired: number;
  cleaned: number;
  purged: number;
  jobsRequeued: number;
  countersPruned: number;
}

/** Runs on the cron trigger (every minute in production) and on an interval in Node. */
export async function sweep(deps: Deps, cfg: Config): Promise<SweepStats> {
  const now = deps.now();
  const expired = await expireDueSessions(deps);
  const due = await deps.db
    .prepare(
      `SELECT id FROM sessions WHERE status IN ('revoked','expired','deleting','deleted') AND COALESCE(cleanup_next_at, 0) <= ?1
       ORDER BY cleanup_next_at LIMIT 50`,
    )
    .bind(now)
    .all<{ id: string }>();
  let cleaned = 0;
  let purged = 0;
  for (const { id } of due.results) {
    const r = await cleanupSession(deps, cfg, id);
    if (r === "deleted") cleaned++;
    if (r === "purged") purged++;
  }
  const jobsRequeued = await recoverJobs(deps, cfg);
  const pr = await deps.db.prepare("DELETE FROM usage_counters WHERE expires_at <= ?1").bind(now).run();
  const stats = { expired, cleaned, purged, jobsRequeued, countersPruned: pr.meta.changes ?? 0 };
  if (expired || cleaned || purged || jobsRequeued) deps.log.event("sweep", stats);
  return stats;
}
