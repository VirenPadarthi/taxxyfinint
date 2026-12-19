import type { Config } from "./config.ts";
import { HttpError, type Deps } from "./types.ts";
import type { SessionRow } from "./session.ts";
import { detectAndValidate } from "./files.ts";
import { storagePrefix } from "./cleanup.ts";
import { createAnalysisJob, JOB_ERROR_MESSAGES } from "./jobs.ts";
import { cleanText, newId } from "./util.ts";
import { quotaError } from "./quota.ts";
import { VERIFICATION_LABELS, type Verification } from "./verify.ts";
import { decRows, vaultFor } from "./vault.ts";

const PREFIXES = "ABCDEFGHJKLMNPQRSTUVWXYZ";

export function sanitizeFileName(raw: string): string {
  let n = raw;
  try {
    n = decodeURIComponent(raw);
  } catch {
    /* keep raw */
  }
  n = n.split(/[\\/]/).pop() ?? "";
  n = cleanText(n, 200).replace(/[<>:"|?*]/g, "_").trim();
  return n || "document";
}

async function nextPrefix(deps: Deps, sessionId: string, cfg: Config): Promise<string> {
  const r = await deps.db.prepare("SELECT COUNT(*) AS n FROM documents WHERE session_id = ?1").bind(sessionId).first<{ n: number }>();
  const n = r?.n ?? 0;
  if (n >= cfg.perSession.documents) throw quotaError(`This session can hold up to ${cfg.perSession.documents} documents.`);
  return PREFIXES[n] ?? "Z";
}

/**
 * Stores a document for the session and queues its analysis. The DB insert is
 * guarded on the session still being active; if it isn't, the object we just
 * wrote is deleted (and the post-revocation storage sweep is the backstop).
 */
async function storeDocument(
  deps: Deps,
  cfg: Config,
  session: SessionRow,
  input: { name: string; bytes: Uint8Array; origin: "upload" | "sample"; sampleId: string | null },
) {
  const detected = await detectAndValidate(input.name, input.bytes, cfg);
  const prefix = await nextPrefix(deps, session.id, cfg);
  const id = newId("doc");
  const key = `${storagePrefix(session.id)}${id}`;
  const encName = await vaultFor(deps.store, session.id).enc(input.name);
  await deps.store.put(key, input.bytes, { httpMetadata: { contentType: "application/octet-stream" } });
  const now = deps.now();
  const r = await deps.db
    .prepare(
      `INSERT INTO documents (id, session_id, name, kind, mime, size_bytes, storage_key, origin, sample_id, ref_prefix, status, page_count, sheet_count, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'queued', ?11, ?12, ?13, ?13
       WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?2 AND status = 'active')
         AND (SELECT COUNT(*) FROM documents WHERE session_id = ?2) < ?14`,
    )
    .bind(
      id,
      session.id,
      encName,
      detected.kind,
      detected.mime,
      input.bytes.length,
      key,
      input.origin,
      input.sampleId,
      prefix,
      detected.pageCount ?? null,
      detected.sheetCount ?? null,
      now,
      cfg.perSession.documents,
    )
    .run();
  if ((r.meta.changes ?? 0) === 0) {
    await deps.store.delete(key);
    throw new HttpError(401, "session_invalid", "This session has ended or is no longer valid.");
  }
  const jobId = await createAnalysisJob(deps, cfg, session.id, id);
  await deps.queue.send({ jobId });
  deps.log.event("document_stored", { kind: detected.kind, origin: input.origin, bytes: input.bytes.length });
  return { id, kind: detected.kind, status: "queued" };
}

export async function uploadDocument(deps: Deps, cfg: Config, session: SessionRow, req: Request, bytes: Uint8Array) {
  if (session.mode !== "real") throw new HttpError(403, "uploads_disabled", "This is a demo session. Use the synthetic samples, or start a document session if uploads are enabled.");
  if (cfg.realIntake === "off" || cfg.uploadsPaused) throw new HttpError(403, "uploads_disabled", "Uploading your own documents is turned off right now.");
  const name = sanitizeFileName(req.headers.get("x-file-name") ?? "document");
  return storeDocument(deps, cfg, session, { name, bytes, origin: "upload", sampleId: null });
}

export async function addSample(deps: Deps, cfg: Config, session: SessionRow, sampleId: unknown) {
  const sample = typeof sampleId === "string" ? deps.samples.get(sampleId) : undefined;
  if (!sample) throw new HttpError(404, "no_sample", "That sample does not exist.");
  if (cfg.uploadsPaused) throw new HttpError(503, "uploads_paused", "Adding documents is paused right now.");
  const bytes = await sample.load();
  return storeDocument(deps, cfg, session, { name: sample.name, bytes, origin: "sample", sampleId: sample.id });
}

export async function listDocuments(deps: Deps, sessionId: string) {
  const rows = await deps.db
    .prepare(
      `SELECT id, name, kind, size_bytes, origin, status, error_code, page_count, sheet_count, doc_type, summary, result_source, provider, model, text_source, ref_prefix, created_at
       FROM documents WHERE session_id = ?1 ORDER BY created_at`,
    )
    .bind(sessionId)
    .all<Record<string, unknown> & { id: string; name: string; summary: string | null; error_code: string | null }>();
  const docs = await decRows(vaultFor(deps.store, sessionId), rows.results, ["name", "summary"]);
  return docs.map((d) => ({ ...d, error_message: d.error_code ? (JOB_ERROR_MESSAGES[d.error_code] ?? "Processing failed.") : null }));
}

export async function documentDetail(deps: Deps, sessionId: string, documentId: string) {
  const doc = (await listDocuments(deps, sessionId)).find((d) => d.id === documentId);
  if (!doc) throw new HttpError(404, "not_found", "Not found.");
  const fields = await deps.db
    .prepare("SELECT id, category, label, value, origin, confidence, source_ref, quote, verification, formula, note FROM fields WHERE document_id = ?1 AND session_id = ?2 ORDER BY ord")
    .bind(documentId, sessionId)
    .all<Record<string, unknown> & { verification: Verification; formula: string | null }>();
  const gaps = await deps.db.prepare("SELECT item, reason FROM gaps WHERE document_id = ?1 AND session_id = ?2").bind(documentId, sessionId).all<{ item: string; reason: string }>();
  const sources = await deps.db
    .prepare("SELECT ref, label, origin FROM sources WHERE document_id = ?1 AND session_id = ?2 ORDER BY rowid")
    .bind(documentId, sessionId)
    .all<{ ref: string; label: string; origin: string }>();
  const v = vaultFor(deps.store, sessionId);
  const decFields = await decRows(v, fields.results as (Record<string, unknown> & { verification: Verification; formula: string | null })[], ["label", "value", "quote", "note", "formula"]);
  return {
    document: doc,
    fields: decFields.map((f) => ({
      ...f,
      formula: f.formula ? JSON.parse(f.formula) : null,
      verification_label: VERIFICATION_LABELS[f.verification] ?? f.verification,
    })),
    gaps: await decRows(v, gaps.results, ["item", "reason"]),
    sources: await decRows(v, sources.results, ["label"]),
  };
}

export async function sourceDetail(deps: Deps, sessionId: string, ref: string) {
  if (!/^[A-Z]\d{1,4}$/.test(ref)) throw new HttpError(404, "not_found", "Not found.");
  const row = await deps.db
    .prepare("SELECT s.ref, s.label, s.origin, s.text, d.name AS document_name, d.id AS document_id FROM sources s JOIN documents d ON d.id = s.document_id WHERE s.session_id = ?1 AND s.ref = ?2")
    .bind(sessionId, ref)
    .first<{ ref: string; label: string; origin: string; text: string; document_name: string; document_id: string }>();
  if (!row) throw new HttpError(404, "not_found", "Not found.");
  const [dec] = await decRows(vaultFor(deps.store, sessionId), [row], ["label", "text", "document_name"]);
  return dec;
}

export async function documentFile(deps: Deps, sessionId: string, documentId: string, inline: boolean): Promise<Response> {
  const doc = await deps.db
    .prepare("SELECT name, kind, mime, storage_key FROM documents WHERE id = ?1 AND session_id = ?2")
    .bind(documentId, sessionId)
    .first<{ name: string; kind: string; mime: string; storage_key: string }>();
  if (!doc) throw new HttpError(404, "not_found", "Not found.");
  if (inline && doc.kind !== "image") throw new HttpError(404, "not_found", "Preview is only available for images.");
  const obj = await deps.store.get(doc.storage_key);
  if (!obj) throw new HttpError(404, "not_found", "Not found.");
  doc.name = (await vaultFor(deps.store, sessionId).dec(doc.name)) ?? "document";
  const ascii = doc.name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return new Response(await obj.arrayBuffer(), {
    headers: {
      // Originals are always served as opaque downloads; image previews only as raster image types.
      "Content-Type": inline ? doc.mime : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
