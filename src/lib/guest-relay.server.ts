// Groq relay for the public GitHub Pages edition of TAXXY (guest/).
//
// The Pages site has no server, so it can't hold an API key. This relay holds
// one (GROQ_API_KEY, from Lovable Cloud → Secrets) and forwards a narrow,
// validated subset of Groq's chat-completions API for visitors who haven't
// added a key of their own.
//
// Privacy rules for this file:
//   - Never log request or response bodies, prompts, documents or the key.
//   - Never store anything. Each request is forwarded and streamed straight back.
//   - Only the listed origins may call it, only the listed models may be used,
//     and request size, token counts and per-visitor rate are capped.

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

export const RELAY_DEFAULTS = {
  origins: ["https://virenpadarthi.github.io"],
  models: ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"],
  maxBodyBytes: 5 * 1024 * 1024, // Groq caps base64 images at about 4 MB
  maxMessages: 40,
  maxCompletionTokens: 6000,
  perVisitor: { requests: 40, windowMs: 10 * 60_000 },
  perInstance: { requests: 1500, windowMs: 60 * 60_000 },
};

export interface RelayEnv {
  GROQ_API_KEY?: string | undefined;
  /** Optional comma-separated extra origins, e.g. for local testing. */
  GUEST_ALLOWED_ORIGINS?: string | undefined;
}

// Best-effort limits kept in this server instance's memory (no database, no logs).
// Groq's own free-tier limits are the hard cap behind these.
const hits = new Map<string, number[]>();
const instanceHits: number[] = [];

export function resetRelayLimitsForTests() {
  hits.clear();
  instanceHits.length = 0;
}

function take(list: number[], now: number, windowMs: number, max: number): boolean {
  while (list.length && (list[0] ?? 0) <= now - windowMs) list.shift();
  if (list.length >= max) return false;
  list.push(now);
  return true;
}

function allowedOrigins(env: RelayEnv): string[] {
  const extra = (env.GUEST_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter((s) => /^https?:\/\/[^/\s]+$/.test(s));
  return [...RELAY_DEFAULTS.origins, ...extra];
}

function corsHeaders(origin: string | null, env: RelayEnv): Record<string, string> {
  const h: Record<string, string> = {
    Vary: "Origin",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (origin && allowedOrigins(env).includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type";
    h["Access-Control-Max-Age"] = "600";
  }
  return h;
}

/** Same error shape as Groq/OpenAI, so the Pages app shows its usual friendly messages. */
function fail(status: number, code: string, message: string, headers: Record<string, string>, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { ...headers, ...extra, "Content-Type": "application/json" },
  });
}

type Json = Record<string, unknown>;

/** Copies only the fields the TAXXY app uses; everything else is dropped. */
export function sanitizeBody(raw: unknown): { ok: true; body: Json } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "Request body must be a JSON object." };
  const b = raw as Json;
  const model = b["model"];
  if (typeof model !== "string" || !RELAY_DEFAULTS.models.includes(model)) {
    return { ok: false, message: "That model isn't available through TAXXY's shared connection." };
  }
  const messages = b["messages"];
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > RELAY_DEFAULTS.maxMessages) {
    return { ok: false, message: "Invalid messages." };
  }
  const clean: { role: string; content: unknown }[] = [];
  for (const m of messages as unknown[]) {
    if (!m || typeof m !== "object") return { ok: false, message: "Invalid messages." };
    const role = (m as Json)["role"];
    const content = (m as Json)["content"];
    if (role !== "system" && role !== "user" && role !== "assistant") return { ok: false, message: "Invalid message role." };
    if (typeof content !== "string" && !Array.isArray(content)) return { ok: false, message: "Invalid message content." };
    if (Array.isArray(content)) {
      for (const part of content as unknown[]) {
        const p = (part && typeof part === "object" ? part : {}) as Json;
        const t = p["type"];
        if (t === "text" && typeof p["text"] === "string") continue;
        const img = p["image_url"];
        const url = img && typeof img === "object" ? (img as Json)["url"] : undefined;
        if (t === "image_url" && typeof url === "string" && /^data:image\/(png|jpeg|webp);base64,/.test(url)) continue;
        return { ok: false, message: "Only text and inline PNG, JPEG or WebP images are accepted." };
      }
    }
    clean.push({ role, content });
  }
  const out: Json = { model, messages: clean };
  if (b["stream"] === true) out["stream"] = true;
  const rf = b["response_format"];
  if (rf && typeof rf === "object" && (rf as Json)["type"] === "json_object") out["response_format"] = { type: "json_object" };
  // Web search: only Groq's built-in browser_search tool, nothing else.
  const tools = b["tools"];
  if (tools !== undefined) {
    const ok = Array.isArray(tools) && tools.length === 1 && tools[0] && typeof tools[0] === "object" && (tools[0] as Json)["type"] === "browser_search";
    if (!ok || model !== "openai/gpt-oss-120b") return { ok: false, message: "Only TAXXY's web search tool is available." };
    out["tools"] = [{ type: "browser_search" }];
    const choice = b["tool_choice"];
    if (choice === "required" || choice === "auto") out["tool_choice"] = choice;
  }
  const effort = b["reasoning_effort"];
  if (effort === "low" || effort === "medium" || effort === "high") out["reasoning_effort"] = effort;
  const temperature = b["temperature"];
  if (typeof temperature === "number" && Number.isFinite(temperature)) out["temperature"] = Math.min(1, Math.max(0, temperature));
  const requested = b["max_completion_tokens"];
  const max = typeof requested === "number" && Number.isFinite(requested) ? requested : RELAY_DEFAULTS.maxCompletionTokens;
  out["max_completion_tokens"] = Math.min(RELAY_DEFAULTS.maxCompletionTokens, Math.max(1, Math.floor(max)));
  return { ok: true, body: out };
}

async function readCapped(request: Request, cap: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > cap) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

function visitorKey(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-real-ip") ||
    (request.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() ||
    "unknown"
  );
}

export async function handleGuestRelay(
  request: Request,
  env: RelayEnv,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<Response> {
  const origin = request.headers.get("origin");
  let self = "";
  try {
    self = new URL(request.url).origin;
  } catch {
    /* leave empty */
  }
  // The TAXXY site itself (same origin as this route, e.g. taxxyfinint.lovable.app or a custom
  // domain) is always allowed; other sites only if listed.
  const originOk = !!origin && (origin === self || allowedOrigins(env).includes(origin));
  const cors = originOk && origin !== self ? corsHeaders(origin, env) : corsHeaders(null, env);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: originOk ? 204 : 403, headers: cors });
  }
  if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.", cors, { Allow: "POST, OPTIONS" });
  if (!originOk) return fail(403, "origin_not_allowed", "This relay only serves the TAXXY website.", cors);

  const key = env.GROQ_API_KEY?.trim();
  if (!key) return fail(503, "relay_not_configured", "TAXXY's shared AI connection isn't set up yet.", cors);

  const t = now();
  if (hits.size > 5000) hits.clear(); // keep memory bounded
  const vk = visitorKey(request);
  let mine = hits.get(vk);
  if (!mine) hits.set(vk, (mine = []));
  if (!take(mine, t, RELAY_DEFAULTS.perVisitor.windowMs, RELAY_DEFAULTS.perVisitor.requests)) {
    return fail(429, "relay_visitor_limit", "You've sent a lot of requests in a short time. Wait a few minutes and try again.", cors, { "Retry-After": "120" });
  }
  if (!take(instanceHits, t, RELAY_DEFAULTS.perInstance.windowMs, RELAY_DEFAULTS.perInstance.requests)) {
    return fail(429, "relay_busy", "TAXXY's shared AI connection is busy. Try again shortly, or add your own free Groq key in Settings.", cors, { "Retry-After": "300" });
  }
  const text = await readCapped(request, RELAY_DEFAULTS.maxBodyBytes);
  if (text === null) return fail(413, "too_large", "That request is too large for the shared connection.", cors);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail(400, "bad_json", "Request body must be JSON.", cors);
  }
  const clean = sanitizeBody(parsed);
  if (!clean.ok) return fail(400, "bad_request", clean.message, cors);

  let upstream: Response;
  try {
    upstream = await fetchImpl(GROQ_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(clean.body),
      signal: request.signal,
    });
  } catch {
    return fail(502, "upstream_unreachable", "Couldn't reach the AI service. Try again shortly.", cors);
  }
  // Only status is ever observable here; bodies stream straight back untouched.
  const headers: Record<string, string> = { ...cors, "Content-Type": upstream.headers.get("content-type") ?? "application/json" };
  const retry = upstream.headers.get("retry-after");
  if (retry) headers["Retry-After"] = retry;
  if (upstream.status === 401 || upstream.status === 403) {
    // The relay's own key is the problem, not the visitor's. Don't surface it as "your key".
    return fail(503, "relay_not_configured", "TAXXY's shared AI connection isn't working right now.", cors);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
