// Durable extraction jobs.
//
// - One job per document (UNIQUE idempotency key) so duplicate dispatches cannot create duplicate work or rows.
// - A job is claimed with an atomic conditional UPDATE and a time-limited lease. A crashed worker's lease
//   expires and the sweeper re-dispatches the job.
// - All results are written in one transaction guarded by "this lease still owns the job AND the session is
//   still active", so a job finishing after the session ended writes nothing.
// - Provider calls that time out have an uncertain outcome. Generative calls create no provider-side record,
//   so a bounded retry (JOB_MAX_ATTEMPTS) is safe from a duplication standpoint; the cost of a possible
//   duplicate call is counted against the spending cap.

import type { Config } from "./config.ts";
import { HttpError, type AnalysisField, type Deps } from "./types.ts";
import { extractSegments, type DocKind } from "./files.ts";
import { docProviderById } from "./providers/index.ts";
import { ProviderError, type RawAnalysis } from "./providers/types.ts";
import { verifyField } from "./verify.ts";
import { assertBudget, consume, dayKey, endOfDay, recordSpend } from "./quota.ts";
import { newId } from "./util.ts";
import { rewriteRefs } from "./samples.ts";
import { vaultFor } from "./vault.ts";

export const MAX_SEGMENTS = 150;
export const MAX_SOURCE_CHARS = 400_000;

export async function createAnalysisJob(deps: Deps, cfg: Config, sessionId: string, documentId: string): Promise<string> {
  const now = deps.now();
  const id = newId("job");
  await deps.db
    .prepare(
      `INSERT INTO jobs (id, session_id, document_id, kind, idempotency_key, status, attempts, max_attempts, not_before, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'analyze', ?4, 'queued', 0, ?5, ?6, ?6, ?6)
       ON CONFLICT (idempotency_key) DO NOTHING`,
    )
    .bind(id, sessionId, documentId, `analyze:${documentId}`, cfg.jobMaxAttempts, now)
    .run();
  const row = await deps.db
    .prepare("SELECT id FROM jobs WHERE idempotency_key = ?1")
    .bind(`analyze:${documentId}`)
    .first<{ id: string }>();
  return row!.id;
}

/** Re-dispatch queued jobs that are due and running jobs whose lease expired. */
export async function recoverJobs(deps: Deps, _cfg: Config): Promise<number> {
  const now = deps.now();
  const due = await deps.db
    .prepare(
      `SELECT j.id FROM jobs j JOIN sessions s ON s.id = j.session_id
       WHERE s.status = 'active' AND (
         (j.status = 'queued' AND j.not_before <= ?1 AND j.updated_at <= ?2) OR
         (j.status = 'running' AND j.lease_until <= ?1)
       ) LIMIT 25`,
    )
    // Freshly queued jobs (< 20 s old) are left to their original dispatch.
    .bind(now, now - 20_000)
    .all<{ id: string }>();
  for (const { id } of due.results) {
    await deps.queue.send({ jobId: id });
  }
  // Running jobs out of attempts: fail them so the visitor sees a terminal state.
  await deps.db
    .prepare(
      `UPDATE jobs SET status = 'failed', last_error_code = COALESCE(last_error_code, 'attempts_exhausted'), updated_at = ?1
       WHERE status IN ('running','queued') AND attempts >= max_attempts AND (lease_until IS NULL OR lease_until <= ?1)`,
    )
    .bind(now)
    .run();
  await deps.db
    .prepare(
      `UPDATE documents SET status = 'failed', error_code = COALESCE(error_code, 'processing_failed'), updated_at = ?1
       WHERE status IN ('queued','parsing','analyzing') AND id IN (SELECT document_id FROM jobs WHERE status = 'failed')`,
    )
    .bind(now)
    .run();
  return due.results.length;
}

interface JobCtx {
  id: string;
  session_id: string;
  document_id: string;
  attempts: number;
  max_attempts: number;
  outcome_uncertain: number;
}

interface DocRow {
  id: string;
  session_id: string;
  name: string;
  kind: DocKind;
  mime: string;
  storage_key: string;
  origin: "upload" | "sample";
  sample_id: string | null;
  ref_prefix: string;
}

function precomputedFor(sample: { precomputed: unknown }, prefix: string): RawAnalysis {
  const p = rewriteRefs(sample.precomputed, prefix) as RawAnalysis;
  return { ...p, transcription: p.transcription ?? [] };
}

const ACTIVE_GUARD = "EXISTS (SELECT 1 FROM sessions WHERE id = ?2 AND status = 'active')";

export async function runJob(deps: Deps, cfg: Config, jobId: string): Promise<"done" | "skipped" | "retry" | "failed"> {
  const now = deps.now();
  const lease = newId("lease");
  // Atomic claim. A job whose previous lease expired while running had an uncertain outcome.
  const claim = await deps.db
    .prepare(
      `UPDATE jobs SET
         outcome_uncertain = CASE WHEN status = 'running' THEN 1 ELSE outcome_uncertain END,
         status = 'running', lease_owner = ?3, lease_until = ?4, attempts = attempts + 1, updated_at = ?5
       WHERE id = ?1 AND attempts < max_attempts AND not_before <= ?5
         AND (status = 'queued' OR (status = 'running' AND lease_until <= ?5))
         AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = jobs.session_id AND s.status = 'active')
       RETURNING id, session_id, document_id, attempts, max_attempts, outcome_uncertain`,
    )
    .bind(jobId, null, lease, now + cfg.jobLeaseMs, now)
    .first<JobCtx>();
  if (!claim) return "skipped";
  const job = claim;
  if (job.outcome_uncertain) deps.log.event("job_retry_after_uncertain_outcome", { attempt: job.attempts });

  const setDoc = (status: string, error: string | null = null) =>
    deps.db
      .prepare(`UPDATE documents SET status = ?3, error_code = ?4, updated_at = ?5 WHERE id = ?1 AND ${ACTIVE_GUARD}`)
      .bind(job.document_id, job.session_id, status, error, deps.now())
      .run();

  try {
    const doc = await deps.db
      .prepare("SELECT id, session_id, name, kind, mime, storage_key, origin, sample_id, ref_prefix FROM documents WHERE id = ?1 AND session_id = ?2")
      .bind(job.document_id, job.session_id)
      .first<DocRow>();
    const session = await deps.db
      .prepare("SELECT mode, provider FROM sessions WHERE id = ?1 AND status = 'active'")
      .bind(job.session_id)
      .first<{ mode: "demo" | "real"; provider: string }>();
    if (!doc || !session) throw new HttpError(410, "session_gone", "Session ended.");
    const vault = vaultFor(deps.store, job.session_id);
    doc.name = (await vault.dec(doc.name)) ?? "document";

    await setDoc("parsing");
    const obj = await deps.store.get(doc.storage_key);
    if (!obj) throw new HttpError(410, "file_missing", "The file is no longer available.");
    const bytes = new Uint8Array(await obj.arrayBuffer());
    const { segments: rawSegments, pageCount, sheetCount } = await extractSegments(doc.kind, bytes, cfg);
    if (rawSegments.length > MAX_SEGMENTS || rawSegments.reduce((s, x) => s + x.text.length, 0) > MAX_SOURCE_CHARS) {
      throw new HttpError(422, "too_much_content", "This document has more content than TAXXY can cite in one session.");
    }
    const segments = rawSegments.map((s, i) => ({ ...s, ref: `${doc.ref_prefix}${i + 1}` }));
    await deps.db
      .prepare(`UPDATE documents SET page_count = COALESCE(?3, page_count), sheet_count = COALESCE(?4, sheet_count) WHERE id = ?1 AND ${ACTIVE_GUARD}`)
      .bind(doc.id, job.session_id, pageCount ?? null, sheetCount ?? null)
      .run();

    // Decide between a live provider call and a labelled precomputed result (synthetic samples only).
    let analysis: RawAnalysis;
    let resultSource: "live" | "precomputed";
    let model: string | null = null;
    let providerId: string | null = null;
    const provider = docProviderById(session.provider, cfg, deps);
    const sample = doc.origin === "sample" && doc.sample_id ? deps.samples.get(doc.sample_id) : undefined;
    const canLive = !!provider && !cfg.providersPaused;
    const liveAllowed =
      doc.origin === "upload"
        ? canLive && cfg.realIntake !== "off" && !cfg.uploadsPaused
        : canLive && cfg.demoLiveAi;
    if (liveAllowed) {
      const bucket = session.mode === "real" ? "provider_calls_real" : "provider_calls_demo";
      const limit = session.mode === "real" ? cfg.global.realProviderCallsPerDay : cfg.global.demoProviderCallsPerDay;
      let allowed = false;
      try {
        await assertBudget(deps.db, cfg.global.providerBudgetMicroUsdPerDay, now);
        allowed = await consume(deps.db, bucket, dayKey(now), limit, endOfDay(now), now);
        if (!allowed) throw new HttpError(429, "daily_quota", "Today's analysis quota is used up. Please try again tomorrow.");
      } catch (e) {
        // Synthetic samples fall back to their labelled precomputed result; uploads fail visibly.
        if (!sample) throw e;
        allowed = false;
      }
      if (allowed) {
        // Re-check the session immediately before disclosure to the provider.
        const still = await deps.db.prepare("SELECT 1 AS ok FROM sessions WHERE id = ?1 AND status = 'active'").bind(job.session_id).first();
        if (!still) throw new HttpError(410, "session_gone", "Session ended.");
        await setDoc("analyzing");
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), cfg.providerTimeoutMs);
        try {
          // PDFs and images are sent as files (layout/OCR); text, CSV and XLSX send only parsed segments.
          const attachFile = doc.kind === "image" || doc.kind === "pdf";
          const out = await provider!.analyze({
            name: doc.name,
            kind: doc.kind,
            mime: doc.mime,
            file: attachFile ? bytes : null,
            segments: segments.map(({ ref, label, text }) => ({ ref, label, text })),
            refPrefix: doc.ref_prefix,
            signal: ac.signal,
          });
          analysis = out.analysis;
          await recordSpend(deps.db, out.usage, cfg.prices, deps.now());
        } finally {
          clearTimeout(timer);
        }
        resultSource = "live";
        model = provider!.model;
        providerId = provider!.id;
      } else {
        analysis = precomputedFor(sample!, doc.ref_prefix);
        resultSource = "precomputed";
      }
    } else if (sample) {
      analysis = precomputedFor(sample, doc.ref_prefix);
      resultSource = "precomputed";
    } else if (!provider) {
      throw new HttpError(503, "no_provider", "Document analysis is not configured on this server.");
    } else {
      throw new HttpError(503, "processing_paused", "Document processing is paused right now.");
    }

    // Transcriptions become citeable sources only when there was no parsed text.
    const allSources = segments.map((s) => ({ ...s, origin: "parsed" as const }));
    if (segments.length === 0) {
      analysis.transcription.forEach((t, i) =>
        allSources.push({ ref: `${doc.ref_prefix}${i + 1}`, label: `${t.label} (transcribed by provider)`, text: t.text, origin: "model_transcription" as never }),
      );
    }
    const srcMap = new Map(allSources.map((s) => [s.ref, { text: s.text, origin: s.origin as "parsed" | "model_transcription" }]));
    const fields = analysis.fields.map((f: AnalysisField) => {
      // A source_ref pointing at another document's prefix is invalid here.
      return { ...f, verification: verifyField(f, srcMap) };
    });

    // Encrypt every document-derived value before it touches the database.
    const encSources = await Promise.all(allSources.map(async (s) => ({ ...s, label: await vault.enc(s.label), text: await vault.enc(s.text) })));
    const encFields = await Promise.all(
      fields.map(async (f) => ({
        ...f,
        label: await vault.enc(f.label),
        value: await vault.enc(f.value),
        quote: await vault.enc(f.quote),
        note: await vault.enc(f.note ?? null),
        formulaEnc: f.formula ? await vault.enc(JSON.stringify(f.formula)) : null,
      })),
    );
    const encGaps = await Promise.all(analysis.not_found.map(async (g) => ({ item: await vault.enc(g.item), reason: await vault.enc(g.reason) })));
    const encSummary = await vault.enc(analysis.summary);

    // Guarded transactional write.
    const t = deps.now();
    const own = "EXISTS (SELECT 1 FROM jobs WHERE id = ?1 AND status = 'succeeded' AND lease_owner = ?3)";
    const stmts = [
      deps.db
        .prepare(`UPDATE jobs SET status = 'succeeded', updated_at = ?4, last_error_code = NULL WHERE id = ?1 AND lease_owner = ?3 AND status = 'running' AND ${ACTIVE_GUARD}`)
        .bind(job.id, job.session_id, lease, t),
      deps.db.prepare(`DELETE FROM sources WHERE document_id = ?4 AND ${own} AND ?2 IS NOT NULL`).bind(job.id, job.session_id, lease, doc.id),
      deps.db.prepare(`DELETE FROM fields WHERE document_id = ?4 AND ${own} AND ?2 IS NOT NULL`).bind(job.id, job.session_id, lease, doc.id),
      deps.db.prepare(`DELETE FROM gaps WHERE document_id = ?4 AND ${own} AND ?2 IS NOT NULL`).bind(job.id, job.session_id, lease, doc.id),
      ...encSources.map((s) =>
        deps.db
          .prepare(`INSERT INTO sources (id, session_id, document_id, ref, label, origin, text) SELECT ?4, ?2, ?5, ?6, ?7, ?8, ?9 WHERE ${own}`)
          .bind(job.id, job.session_id, lease, newId("src"), doc.id, s.ref, s.label, s.origin, s.text),
      ),
      ...encFields.map((f, i) =>
        deps.db
          .prepare(
            `INSERT INTO fields (id, session_id, document_id, ord, category, label, value, origin, confidence, source_ref, quote, verification, formula, note)
             SELECT ?4, ?2, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16 WHERE ${own}`,
          )
          .bind(
            job.id,
            job.session_id,
            lease,
            newId("fld"),
            doc.id,
            i,
            f.category,
            f.label,
            f.value,
            f.origin,
            f.confidence,
            f.source_ref,
            f.quote,
            f.verification,
            f.formulaEnc,
            f.note,
          ),
      ),
      ...encGaps.map((g) =>
        deps.db
          .prepare(`INSERT INTO gaps (id, session_id, document_id, item, reason) SELECT ?4, ?2, ?5, ?6, ?7 WHERE ${own}`)
          .bind(job.id, job.session_id, lease, newId("gap"), doc.id, g.item, g.reason),
      ),
      deps.db
        .prepare(
          `UPDATE documents SET status = 'ready', error_code = NULL, doc_type = ?4, summary = ?5, result_source = ?6, provider = ?7, model = ?8,
             text_source = ?9, updated_at = ?10 WHERE id = ?11 AND ${own}`,
        )
        .bind(
          job.id,
          job.session_id,
          lease,
          analysis.doc_type,
          encSummary,
          resultSource,
          providerId,
          model,
          segments.length ? "parsed" : analysis.transcription.length ? "model_transcription" : "none",
          t,
          doc.id,
        ),
    ];
    const res = await deps.db.batch(stmts);
    if ((res[0].meta.changes ?? 0) === 0) {
      deps.log.event("job_result_discarded");
      return "skipped";
    }
    deps.log.event("job_done", { source: resultSource, fields: fields.length, attempt: job.attempts });
    return "done";
  } catch (e) {
    const t = deps.now();
    if (e instanceof ProviderError && e.retryable && job.attempts < job.max_attempts) {
      await deps.db
        .prepare(
          `UPDATE jobs SET status = 'queued', lease_owner = NULL, not_before = ?3, last_error_code = ?4, outcome_uncertain = ?5, updated_at = ?6
           WHERE id = ?1 AND lease_owner = ?2 AND status = 'running'`,
        )
        .bind(job.id, lease, t + 15_000 * job.attempts, e.code, e.uncertain ? 1 : 0, t)
        .run();
      await setDoc("queued", "retrying");
      deps.log.event("job_retry", { code: e.code, uncertain: e.uncertain });
      return "retry";
    }
    const code = e instanceof HttpError || e instanceof ProviderError ? e.code : "processing_failed";
    await deps.db
      .prepare("UPDATE jobs SET status = 'failed', lease_owner = NULL, last_error_code = ?3, updated_at = ?4 WHERE id = ?1 AND lease_owner = ?2")
      .bind(job.id, lease, code, t)
      .run();
    await setDoc("failed", code);
    deps.log.event("job_failed", { code });
    return "failed";
  }
}

export const JOB_ERROR_MESSAGES: Record<string, string> = {
  retrying: "The analysis service was busy. Retrying automatically…",
  provider_rate_limited: "The analysis service is busy. Please try again in a minute.",
  provider_unavailable: "The analysis service is unavailable right now.",
  provider_timeout: "The analysis took too long and was stopped.",
  provider_network: "TAXXY couldn't reach the analysis service.",
  provider_auth: "Document analysis is misconfigured on the server.",
  provider_rejected: "The analysis service rejected this document.",
  provider_blocked: "The analysis service declined to process this document.",
  provider_bad_output: "The analysis came back in an unusable format.",
  attempts_exhausted: "Processing failed after retrying.",
  processing_failed: "Processing failed.",
  too_much_content: "This document has more content than TAXXY can cite in one session.",
  daily_quota: "Today's analysis quota is used up. Please try again tomorrow.",
  budget_reached: "Today's AI usage budget is used up. Live analysis resumes tomorrow (UTC).",
  no_provider: "Document analysis is not configured on this server.",
  processing_paused: "Document processing is paused right now.",
  file_missing: "The file is no longer available.",
  corrupt_file: "The file appears to be damaged and could not be read.",
  decompression_limit: "The file expands beyond TAXXY's safety limits.",
  active_content: "This file contains active content TAXXY doesn't accept.",
  too_many_cells: "The workbook is too large.",
};
