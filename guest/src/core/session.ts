// Anonymous, temporary guest sessions.
//
// The browser receives a random 256-bit bearer credential once, at creation. The
// server stores only its SHA-256. The credential is sent in the Authorization
// header (never a cookie or URL). Idle and absolute deadlines are enforced on
// every request, independent of the cleanup job.

import type { Config } from "./config.ts";
import { HttpError, type Deps } from "./types.ts";
import { b64url, newId, randomBytes, sha256Hex } from "./util.ts";
import { createSessionKey } from "./vault.ts";

export interface SessionRow {
  id: string;
  mode: "demo" | "real";
  status: string;
  provider: string;
  created_at: number;
  last_seen_at: number;
  idle_expires_at: number;
  absolute_expires_at: number;
}

const TOKEN_RE = /^tx_[A-Za-z0-9_-]{43}$/;

export const invalidSession = () =>
  new HttpError(401, "session_invalid", "This session has ended or is no longer valid. Start a new session to continue.");

export function tokenFrom(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer (\S+)$/.exec(h);
  if (!m || !TOKEN_RE.test(m[1])) return null;
  return m[1];
}

export async function createSession(deps: Deps, cfg: Config, mode: "demo" | "real", provider: string) {
  const now = deps.now();
  const token = `tx_${b64url(randomBytes(32))}`;
  const id = newId("ses");
  const tokenHash = await sha256Hex(token);
  const idle = Math.min(now + cfg.idleTimeoutMs, now + cfg.maxLifetimeMs);
  await deps.db
    .prepare(
      `INSERT INTO sessions (id, token_hash, mode, status, provider, created_at, last_seen_at, idle_expires_at, absolute_expires_at)
       VALUES (?1, ?2, ?3, 'active', ?4, ?5, ?5, ?6, ?7)`,
    )
    .bind(id, tokenHash, mode, provider, now, idle, now + cfg.maxLifetimeMs)
    .run();
  try {
    await createSessionKey(deps.store, id);
  } catch (e) {
    await revokeSession(deps, id, "key_creation_failed");
    throw e;
  }
  deps.log.event("session_created", { mode });
  const row: SessionRow = {
    id,
    mode,
    status: "active",
    provider,
    created_at: now,
    last_seen_at: now,
    idle_expires_at: idle,
    absolute_expires_at: now + cfg.maxLifetimeMs,
  };
  return { token, row };
}

export function publicSession(row: SessionRow, now: number) {
  return {
    mode: row.mode,
    provider: row.provider,
    createdAt: row.created_at,
    idleExpiresAt: row.idle_expires_at,
    absoluteExpiresAt: row.absolute_expires_at,
    serverNow: now,
  };
}

/**
 * Resolve and authorise the caller's session. `touch` extends the idle deadline
 * (never beyond the absolute deadline) and is used only for user-initiated actions.
 */
export async function requireSession(deps: Deps, cfg: Config, req: Request, opts: { touch: boolean }): Promise<SessionRow> {
  const token = tokenFrom(req);
  if (!token) throw invalidSession();
  const hash = await sha256Hex(token);
  const row = await deps.db
    .prepare(
      "SELECT id, mode, status, provider, created_at, last_seen_at, idle_expires_at, absolute_expires_at FROM sessions WHERE token_hash = ?1",
    )
    .bind(hash)
    .first<SessionRow>();
  if (!row || row.status !== "active") throw invalidSession();
  const now = deps.now();
  if (now >= row.idle_expires_at || now >= row.absolute_expires_at) {
    await expireSession(deps, row.id, now >= row.absolute_expires_at ? "max_lifetime" : "idle");
    throw invalidSession();
  }
  if (opts.touch && now - row.last_seen_at >= cfg.touchThrottleMs) {
    const idle = Math.min(now + cfg.idleTimeoutMs, row.absolute_expires_at);
    const r = await deps.db
      .prepare("UPDATE sessions SET last_seen_at = ?1, idle_expires_at = ?2 WHERE id = ?3 AND status = 'active'")
      .bind(now, idle, row.id)
      .run();
    if ((r.meta.changes ?? 0) === 0) throw invalidSession();
    row.last_seen_at = now;
    row.idle_expires_at = idle;
  }
  return row;
}

/** Revoke: the credential hash is erased immediately so the token can never resolve again. */
export async function revokeSession(deps: Deps, sessionId: string, reason: string): Promise<boolean> {
  const now = deps.now();
  const r = await deps.db
    .prepare(
      `UPDATE sessions SET status = 'revoked', token_hash = NULL, ended_at = ?1, end_reason = ?2, cleanup_next_at = ?1
       WHERE id = ?3 AND status = 'active'`,
    )
    .bind(now, reason, sessionId)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function expireSession(deps: Deps, sessionId: string, reason: string) {
  const now = deps.now();
  await deps.db
    .prepare(
      `UPDATE sessions SET status = 'expired', token_hash = NULL, ended_at = ?1, end_reason = ?2, cleanup_next_at = ?1
       WHERE id = ?3 AND status = 'active'`,
    )
    .bind(now, reason, sessionId)
    .run();
}

/** Expire every active session past a deadline (run by the scheduled sweeper). */
export async function expireDueSessions(deps: Deps): Promise<number> {
  const now = deps.now();
  const r = await deps.db
    .prepare(
      `UPDATE sessions SET status = 'expired', token_hash = NULL, ended_at = ?1,
         end_reason = CASE WHEN absolute_expires_at <= ?1 THEN 'max_lifetime' ELSE 'idle' END,
         cleanup_next_at = ?1
       WHERE status = 'active' AND (idle_expires_at <= ?1 OR absolute_expires_at <= ?1)`,
    )
    .bind(now)
    .run();
  return r.meta.changes ?? 0;
}

/** Look up a session by credential for end-session (any status). */
export async function sessionIdForToken(deps: Deps, token: string): Promise<{ id: string; status: string } | null> {
  const hash = await sha256Hex(token);
  return deps.db.prepare("SELECT id, status FROM sessions WHERE token_hash = ?1").bind(hash).first<{ id: string; status: string }>();
}
