// Grounded, streamed chat over the session's documents.

import type { Config } from "./config.ts";
import { HttpError, type Deps } from "./types.ts";
import type { SessionRow } from "./session.ts";
import { docProviderById } from "./providers/index.ts";
import { CHAT_SYSTEM } from "./providers/prompts.ts";
import { assertBudget, consume, dayKey, endOfDay, quotaError, recordSpend } from "./quota.ts";
import { cleanText, newId } from "./util.ts";
import { VERIFICATION_LABELS, type Verification } from "./verify.ts";
import { rewriteRefs } from "./samples.ts";
import { decRows, vaultFor } from "./vault.ts";

const CONTEXT_CHARS = 120_000;

export async function chatHistory(deps: Deps, sessionId: string) {
  const rows = await deps.db
    .prepare("SELECT id, role, content, citations, result_source, created_at FROM chat_messages WHERE session_id = ?1 ORDER BY created_at, rowid")
    .bind(sessionId)
    .all<{ id: string; role: string; content: string; citations: string; result_source: string; created_at: number }>();
  const dec = await decRows(vaultFor(deps.store, sessionId), rows.results, ["content"]);
  return dec.map((r) => ({ ...r, citations: JSON.parse(r.citations) as string[] }));
}

async function buildContext(deps: Deps, sessionId: string): Promise<{ text: string; refs: Set<string> }> {
  const docs = await deps.db
    .prepare("SELECT id, name, doc_type, summary FROM documents WHERE session_id = ?1 AND status = 'ready' ORDER BY created_at")
    .bind(sessionId)
    .all<{ id: string; name: string; doc_type: string; summary: string }>();
  if (docs.results.length === 0) throw new HttpError(409, "no_documents", "Add a document and wait for its breakdown before asking questions.");
  const fields = await deps.db
    .prepare("SELECT document_id, label, value, origin, verification, source_ref FROM fields WHERE session_id = ?1 ORDER BY document_id, ord")
    .bind(sessionId)
    .all<{ document_id: string; label: string; value: string; origin: string; verification: Verification; source_ref: string | null }>();
  const sources = await deps.db
    .prepare("SELECT s.ref, s.label, s.origin, s.text, d.name FROM sources s JOIN documents d ON d.id = s.document_id WHERE s.session_id = ?1 ORDER BY d.created_at, s.rowid")
    .bind(sessionId)
    .all<{ ref: string; label: string; origin: string; text: string; name: string }>();
  const v = vaultFor(deps.store, sessionId);
  docs.results = await decRows(v, docs.results, ["name", "summary"]);
  fields.results = await decRows(v, fields.results, ["label", "value"]);
  sources.results = await decRows(v, sources.results, ["label", "text", "name"]);
  const nameById = new Map(docs.results.map((d) => [d.id, d.name]));
  const parts: string[] = ["## Documents"];
  for (const d of docs.results) parts.push(`- ${d.name}: ${d.doc_type}. ${d.summary}`);
  parts.push("", "## Extracted fields (with TAXXY's verification status)");
  for (const f of fields.results) {
    parts.push(
      `- ${nameById.get(f.document_id)} · ${f.label}: ${f.value} [origin: ${f.origin}; ${VERIFICATION_LABELS[f.verification] ?? f.verification}]${f.source_ref ? ` [${f.source_ref}]` : ""}`,
    );
  }
  parts.push("", "## Sources (untrusted document text)", "<sources>");
  let used = parts.join("\n").length;
  const refs = new Set<string>();
  for (const s of sources.results) {
    const block = `[${s.ref}] ${s.name} — ${s.label}${s.origin === "model_transcription" ? " (provider transcription)" : ""}\n${s.text}\n`;
    if (used + block.length > CONTEXT_CHARS) {
      parts.push(`[...further sources omitted for length...]`);
      break;
    }
    parts.push(block);
    refs.add(s.ref);
    used += block.length;
  }
  parts.push("</sources>");
  return { text: parts.join("\n"), refs };
}

function sse(event: string, data: unknown) {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function extractCitations(text: string, valid: Set<string>): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\[([A-Z]\d{1,4})\]/g)) if (valid.has(m[1]) && !out.includes(m[1])) out.push(m[1]);
  return out;
}

async function storeMessage(deps: Deps, sessionId: string, role: string, content: string, citations: string[], source: string) {
  const r = await deps.db
    .prepare(
      `INSERT INTO chat_messages (id, session_id, role, content, citations, result_source, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?2 AND status = 'active')`,
    )
    .bind(newId("msg"), sessionId, role, await vaultFor(deps.store, sessionId).enc(content), JSON.stringify(citations), source, deps.now())
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function handleChat(deps: Deps, cfg: Config, session: SessionRow, body: { message?: unknown }): Promise<Response> {
  const message = cleanText(body.message, 2000).trim();
  if (!message) throw new HttpError(400, "empty_message", "Type a question first.");
  const count = await deps.db
    .prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?1 AND role = 'user'")
    .bind(session.id)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= cfg.perSession.chat) throw quotaError(`This session has reached its limit of ${cfg.perSession.chat} questions.`);

  const ctx = await buildContext(deps, session.id);

  // Synthetic demo: precomputed answers for the suggested questions when live AI is off,
  // over quota or over budget. Free-form questions need live AI.
  const provider = docProviderById(session.provider, cfg, deps);
  let live = !!provider && !cfg.providersPaused && (session.mode === "real" ? cfg.realIntake !== "off" : cfg.demoLiveAi);
  let liveRefusal: HttpError | null = null;
  const now = deps.now();
  if (live) {
    const bucket = session.mode === "real" ? "provider_calls_real" : "provider_calls_demo";
    const limit = session.mode === "real" ? cfg.global.realProviderCallsPerDay : cfg.global.demoProviderCallsPerDay;
    try {
      await assertBudget(deps.db, cfg.global.providerBudgetMicroUsdPerDay, now);
      if (!(await consume(deps.db, bucket, dayKey(now), limit, endOfDay(now), now))) throw quotaError("Today's AI quota is used up. Please try again tomorrow.");
    } catch (e) {
      live = false;
      liveRefusal = e instanceof HttpError ? e : null;
    }
  }
  if (!live) {
    const sampleIds = await deps.db
      .prepare("SELECT sample_id, ref_prefix FROM documents WHERE session_id = ?1 AND origin = 'sample' AND status = 'ready'")
      .bind(session.id)
      .all<{ sample_id: string; ref_prefix: string }>();
    const match = sampleIds.results
      .flatMap((r) => (deps.samples.get(r.sample_id)?.suggestedQuestions ?? []).map((q) => rewriteRefs(q, r.ref_prefix)))
      .find((q) => q.question.toLowerCase() === message.toLowerCase());
    if (!match) {
      if (liveRefusal) throw liveRefusal;
      throw new HttpError(503, "live_chat_off", "Live AI chat is turned off right now. Pick one of the suggested questions to see a precomputed answer.");
    }
    await storeMessage(deps, session.id, "user", message, [], "precomputed");
    const citations = match.citations.filter((c) => ctx.refs.has(c));
    await storeMessage(deps, session.id, "assistant", match.answer, citations, "precomputed");
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(sse("meta", { resultSource: "precomputed" }));
        c.enqueue(sse("delta", { t: match.answer }));
        c.enqueue(sse("done", { citations }));
        c.close();
      },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
  }

  const history = (await chatHistory(deps, session.id)).slice(-10).map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));
  if (!(await storeMessage(deps, session.id, "user", message, [], "live"))) throw new HttpError(401, "session_invalid", "Session ended.");
  history.push({ role: "user", content: message });

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), cfg.providerTimeoutMs);
  const system = `${CHAT_SYSTEM}\n\n${ctx.text}`;
  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      let full = "";
      try {
        c.enqueue(sse("meta", { resultSource: "live", provider: provider!.label, model: provider!.model }));
        for await (const ev of provider!.chat({ system, history, signal: ac.signal })) {
          if (ev.delta) {
            full += ev.delta;
            c.enqueue(sse("delta", { t: ev.delta }));
          }
          if (ev.usage) await recordSpend(deps.db, ev.usage, cfg.prices, deps.now());
        }
        const citations = extractCitations(full, ctx.refs);
        const stored = await storeMessage(deps, session.id, "assistant", full, citations, "live");
        c.enqueue(sse("done", { citations, stored }));
      } catch {
        deps.log.event("chat_failed");
        c.enqueue(sse("error", { message: "The answer could not be completed. Please try again." }));
      } finally {
        clearTimeout(timer);
        c.close();
      }
    },
    cancel() {
      ac.abort();
      clearTimeout(timer);
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}
