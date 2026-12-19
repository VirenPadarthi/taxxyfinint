// HTTP API. Every route except /api/config and session creation requires a
// valid, active session credential, and every query is scoped to that session.

import { applyOperatorFlags, loadConfig, type Config } from "./config.ts";
import { HttpError, type Deps } from "./types.ts";
import { createSession, invalidSession, publicSession, requireSession, revokeSession, sessionIdForToken, tokenFrom } from "./session.ts";
import { cleanupSession } from "./cleanup.ts";
import { addSample, documentDetail, documentFile, listDocuments, sourceDetail, uploadDocument } from "./documents.ts";
import { chatHistory, handleChat } from "./chat.ts";
import { handleSearch, searchHistory } from "./search.ts";
import { buildExport } from "./export.ts";
import { consume, dayKey, endOfDay, quotaError } from "./quota.ts";
import { docProviderFor, PROVIDER_DISCLOSURE, searchProviderFor } from "./providers/index.ts";
import { SUPPORTED_SUMMARY } from "./files.ts";
import { b64url, errorResponse, hmacHex, json, randomBytes, readJson, readLimited, safeEqual, withSecurityHeaders } from "./util.ts";

export async function getConfig(deps: Deps): Promise<Config> {
  return applyOperatorFlags(loadConfig(deps.env), deps.db);
}

function checkOrigin(req: Request, deps: Deps) {
  if (req.method === "GET" || req.method === "HEAD") return;
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw new HttpError(403, "cross_site", "Cross-site requests are not allowed.");
  const origin = req.headers.get("origin");
  if (origin) {
    const self = new URL(req.url).origin;
    const allowed = (deps.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (origin !== self && !allowed.includes(origin)) throw new HttpError(403, "cross_site", "Cross-site requests are not allowed.");
  }
}

async function clientKey(req: Request, deps: Deps, now: number) {
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-taxxy-client-ip") ?? "unknown";
  return hmacHex(deps.env.RATE_LIMIT_SECRET ?? "dev-only-secret", `${dayKey(now)}|${ip}`);
}

export async function handleApi(req: Request, deps: Deps): Promise<Response> {
  try {
    const res = await route(req, deps);
    return withSecurityHeaders(res);
  } catch (e) {
    if (e instanceof HttpError) return withSecurityHeaders(errorResponse(e));
    // Unexpected failure: give the visitor a short reference they can quote; log the same reference (no content).
    const ref = b64url(randomBytes(4)).toUpperCase();
    deps.log.event("unhandled_error", { ref, route: new URL(req.url).pathname.split("/").slice(0, 3).join("/"), kind: e instanceof Error ? e.name : typeof e });
    return withSecurityHeaders(json({ error: "internal", message: `Something went wrong on our side. Please try again. (Reference ${ref})`, ref }, 500));
  }
}

async function route(req: Request, deps: Deps): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const m = req.method;
  checkOrigin(req, deps);
  const cfg = await getConfig(deps);

  if (path === "/api/config" && m === "GET") {
    const doc = docProviderFor(cfg, deps);
    const search = searchProviderFor(cfg, deps);
    return json({
      realIntake: cfg.realIntake,
      uploadsPaused: cfg.uploadsPaused,
      providersPaused: cfg.providersPaused,
      demoLiveAi: cfg.demoLiveAi && !!doc && !cfg.providersPaused,
      docProvider: doc ? { id: doc.id, name: PROVIDER_DISCLOSURE[doc.id]?.name ?? doc.label, model: doc.model, terms: PROVIDER_DISCLOSURE[doc.id]?.docs ?? "" } : null,
      searchProvider: search && !cfg.providersPaused ? { id: search.id, name: PROVIDER_DISCLOSURE[search.id]?.name ?? search.label } : null,
      idleTimeoutSeconds: cfg.idleTimeoutMs / 1000,
      maxLifetimeSeconds: cfg.maxLifetimeMs / 1000,
      limits: { maxFileBytes: cfg.maxFileBytes, maxPdfPages: cfg.maxPdfPages, documentsPerSession: cfg.perSession.documents, chatPerSession: cfg.perSession.chat, searchesPerSession: cfg.perSession.searches },
      formats: SUPPORTED_SUMMARY,
      samples: deps.samples.list().map((s) => ({ id: s.id, name: s.name, description: s.description, suggestedQuestions: s.suggestedQuestions.map((q) => q.question) })),
      securityContact: deps.env.SECURITY_CONTACT ?? null,
      cleanup: { sweepIntervalSeconds: Number(deps.env.CLEANUP_INTERVAL_SECONDS ?? 60), purgeGraceSeconds: cfg.purgeGraceMs / 1000 },
    });
  }

  if (path === "/api/session" && m === "POST") {
    const body = await readJson<{ mode?: string; acceptedDisclosure?: boolean }>(req);
    const mode = body.mode === "real" ? "real" : "demo";
    if (body.acceptedDisclosure !== true) throw new HttpError(400, "disclosure_required", "Please confirm you've read what happens to your data.");
    if (mode === "real") {
      if (cfg.realIntake === "off" || cfg.uploadsPaused) throw new HttpError(403, "uploads_disabled", "Uploading your own documents is turned off right now.");
      if (cfg.realIntake === "staging") {
        const key = req.headers.get("x-taxxy-intake-key") ?? "";
        const expected = deps.env.STAGING_INTAKE_KEY ?? "";
        if (!expected || !key || !(await safeEqual(key, expected))) throw new HttpError(403, "uploads_disabled", "Uploading your own documents is turned off right now.");
      }
    }
    const now = deps.now();
    const ck = await clientKey(req, deps, now);
    if (!(await consume(deps.db, "client_sessions_hour", ck, cfg.perClientSessionsPerHour, now + 3_600_000, now))) {
      throw quotaError("Too many new sessions from this network. Please wait a while and try again.");
    }
    if (!(await consume(deps.db, "sessions_day", dayKey(now), cfg.global.sessionsPerDay, endOfDay(now), now))) {
      throw quotaError("TAXXY has reached today's session limit. Please try again tomorrow.");
    }
    const active = await deps.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE status = 'active'").first<{ n: number }>();
    if ((active?.n ?? 0) >= cfg.global.maxActiveSessions) throw quotaError("TAXXY is at capacity right now. Please try again in a few minutes.");
    const provider = docProviderFor(cfg, deps);
    const { token, row } = await createSession(deps, cfg, mode, provider?.id ?? "none");
    return json({ token, session: publicSession(row, now) }, 201);
  }

  if (path === "/api/session/end" && m === "POST") {
    // Idempotent and non-revealing: unknown, already-ended and active tokens all get 200.
    const token = tokenFrom(req);
    if (token) {
      const s = await sessionIdForToken(deps, token);
      if (s && s.status === "active" && (await revokeSession(deps, s.id, "user_ended"))) {
        deps.log.event("session_ended_by_user");
        deps.defer(cleanupSession(deps, cfg, s.id).catch(() => {}));
      }
    }
    return json({ ended: true, deletion: "scheduled" });
  }

  if (!path.startsWith("/api/")) throw new HttpError(404, "not_found", "Not found.");

  // ---- Authenticated routes ------------------------------------------------
  const touch = m !== "GET" || path === "/api/export" || path.endsWith("/file");
  const session = await requireSession(deps, cfg, req, { touch });
  const now = deps.now();

  if (path === "/api/session" && m === "GET") return json({ session: publicSession(session, now) });
  if (path === "/api/session/keepalive" && m === "POST") return json({ session: publicSession(session, now) });

  if (path === "/api/documents" && m === "GET") return json({ documents: await listDocuments(deps, session.id) });
  if (path === "/api/documents" && m === "POST") {
    const ct = (req.headers.get("content-type") ?? "").toLowerCase();
    if (!ct.startsWith("application/octet-stream")) throw new HttpError(415, "bad_content_type", "Upload the file as raw bytes.");
    if (session.mode !== "real" || cfg.realIntake === "off" || cfg.uploadsPaused) {
      throw new HttpError(403, "uploads_disabled", "Uploading your own documents is turned off right now.");
    }
    const bytes = await readLimited(req, cfg.maxFileBytes);
    return json(await uploadDocument(deps, cfg, session, req, bytes), 202);
  }
  if (path === "/api/documents/sample" && m === "POST") {
    const body = await readJson<{ sampleId?: string }>(req);
    return json(await addSample(deps, cfg, session, body.sampleId), 202);
  }
  let mm = /^\/api\/documents\/(doc_[A-Za-z0-9_-]{22})(\/file|\/preview)?$/.exec(path);
  if (mm && m === "GET") {
    if (mm[2] === "/file") return documentFile(deps, session.id, mm[1], false);
    if (mm[2] === "/preview") return documentFile(deps, session.id, mm[1], true);
    return json(await documentDetail(deps, session.id, mm[1]));
  }
  mm = /^\/api\/sources\/([A-Z]\d{1,4})$/.exec(path);
  if (mm && m === "GET") return json({ source: await sourceDetail(deps, session.id, mm[1]) });

  if (path === "/api/chat" && m === "GET") return json({ messages: await chatHistory(deps, session.id) });
  if (path === "/api/chat" && m === "POST") return handleChat(deps, cfg, session, await readJson(req));

  if (path === "/api/search" && m === "GET") return json({ searches: await searchHistory(deps, session.id) });
  if (path === "/api/search" && m === "POST") return json(await handleSearch(deps, cfg, session, await readJson(req)));

  if (path === "/api/export" && m === "GET") {
    if (!(await consume(deps.db, "exports_session", session.id, cfg.perSession.exports, session.absolute_expires_at + 3_600_000, now))) {
      throw quotaError("This session has reached its export limit.");
    }
    const format = url.searchParams.get("format") ?? "";
    const out = await buildExport(deps, session.id, format);
    const stamp = new Date(now).toISOString().slice(0, 16).replace(/[-:T]/g, "");
    return new Response(out.body as BodyInit, {
      headers: { "Content-Type": out.type, "Content-Disposition": `attachment; filename="taxxy-report-${stamp}.${out.ext}"` },
    });
  }

  throw new HttpError(404, "not_found", "Not found.");
}

export { invalidSession };
