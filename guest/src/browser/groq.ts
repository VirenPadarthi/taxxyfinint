// Groq adapter (OpenAI-compatible chat completions). Called either directly from
// the visitor's browser with their own free key, or (no key) through TAXXY's
// relay, which holds a key server-side and forwards to the same Groq endpoint.
// Used for every uploaded document because Groq's terms say it doesn't train on API inputs.

import { ANALYSIS_JSON_SCHEMA, ANALYSIS_SYSTEM, analysisUserText } from "../core/providers/prompts.ts";
import {
  classifyFetchError,
  classifyHttp,
  parseJsonLoose,
  providerErrorDetail,
  sseData,
  validateAnalysis,
  ProviderError,
  type DocumentProvider,
  type SearchProviderImpl,
  type WebResult,
} from "../core/providers/types.ts";
import { toBase64 } from "../core/util.ts";

const URL_CHAT = "https://api.groq.com/openai/v1/chat/completions";

export interface GroqModels {
  text: string;
  vision: string;
  search: string;
}

export const DEFAULT_GROQ_MODELS: GroqModels = {
  text: "openai/gpt-oss-120b",
  vision: "qwen/qwen3.8-27b",
  search: "openai/gpt-oss-120b",
};

interface ChatCompletion {
  choices?: {
    message?: {
      content?: string | null;
      executed_tools?: { output?: unknown; search_results?: { results?: { title?: string; url?: string; content?: string; published_date?: string }[] } }[];
    };
    delta?: { content?: string | null };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number } };
}

const JSON_ONLY = `\n\nReply with ONE JSON object only (no markdown fences), matching this JSON Schema:\n${JSON.stringify(ANALYSIS_JSON_SCHEMA)}`;

/** With an apiKey: calls Groq directly. Without one: calls `endpoint` (the TAXXY relay) with no credentials. */
export function groqProvider(apiKey: string, models: GroqModels, fetchImpl: typeof fetch, endpoint = URL_CHAT): DocumentProvider & SearchProviderImpl {
  const post = async (body: unknown, signal: AbortSignal) => {
    let res: Response;
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      res = await fetchImpl(apiKey ? URL_CHAT : endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
    } catch (e) {
      throw classifyFetchError(e, signal);
    }
    if (!res.ok) throw classifyHttp(res.status, await providerErrorDetail(res));
    return res;
  };
  const usage = (r: ChatCompletion) => {
    const u = r.usage ?? r.x_groq?.usage;
    return { inTokens: u?.prompt_tokens ?? 0, outTokens: u?.completion_tokens ?? 0 };
  };

  return {
    id: "groq",
    label: "Groq",
    model: models.text,
    async analyze(input) {
      const text = analysisUserText({ name: input.name, kind: input.kind, segments: input.segments, refPrefix: input.refPrefix, hasFile: false });
      const isImage = !!input.file && input.mime.startsWith("image/");
      if (input.file && !isImage) {
        // Groq models accept text and images, not PDF files. Text-layer PDFs arrive as segments.
        throw new ProviderError("scanned_pdf_unsupported", false, false);
      }
      const userContent = isImage
        ? [
            { type: "text", text },
            { type: "image_url", image_url: { url: `data:${input.mime};base64,${toBase64(input.file!)}` } },
          ]
        : text;
      const res = await post(
        {
          model: isImage ? models.vision : models.text,
          messages: [
            { role: "system", content: ANALYSIS_SYSTEM + JSON_ONLY },
            { role: "user", content: userContent },
          ],
          // JSON mode for text; some vision models reject it, so validation is done here either way.
          ...(isImage ? {} : { response_format: { type: "json_object" } }),
          temperature: 0.1,
          max_completion_tokens: 6000,
        },
        input.signal,
      );
      const body = (await res.json()) as ChatCompletion;
      const content = body.choices?.[0]?.message?.content ?? "";
      if (!content.trim()) throw new ProviderError("provider_bad_output", false, false);
      return { analysis: validateAnalysis(parseJsonLoose(content)), usage: usage(body) };
    },
    async *chat(input) {
      const res = await post(
        {
          model: models.text,
          messages: [{ role: "system", content: input.system }, ...input.history],
          stream: true,
          temperature: 0.2,
          max_completion_tokens: 1500,
        },
        input.signal,
      );
      try {
        for await (const data of sseData(res.body!)) {
          if (data === "[DONE]") break;
          const ev = JSON.parse(data) as ChatCompletion;
          const t = ev.choices?.[0]?.delta?.content;
          if (t) yield { delta: t };
          if (ev.x_groq?.usage) yield { usage: usage(ev) };
        }
      } catch (e) {
        throw classifyFetchError(e, input.signal);
      }
    },
    async search({ topic, kind, signal }) {
      const res = await post(
        {
          model: models.search,
          messages: [
            {
              role: "user",
              content:
                kind === "ask"
                  ? `Today is ${new Date().toISOString().slice(0, 10)}. Answer this question clearly and concisely for a general audience. Search the web for anything current (news, prices, recent events) and cite sources as markdown links. If it asks for tax, legal or investment advice, give general information and say it isn't professional advice.\n\nQuestion: ${topic}`
                  : kind === "news"
                    ? `Today is ${new Date().toISOString().slice(0, 10)}. Find news from the past two weeks about: ${topic}. Summarise the main developments in 3 to 5 short bullet points and cite sources.`
                    : `Search the web for: ${topic}. Summarise the key facts in 3 short bullet points and cite sources.`,
            },
          ],
          temperature: 0.2,
          // Groq's built-in web search for GPT-OSS models (the older groq/compound models were retired in 2026).
          tools: [{ type: "browser_search" }],
          tool_choice: "required",
          reasoning_effort: "low",
        },
        signal,
      );
      const body = (await res.json()) as ChatCompletion;
      const msg = body.choices?.[0]?.message;
      const seen = new Set<string>();
      const results: WebResult[] = [];
      for (const tool of msg?.executed_tools ?? []) {
        for (const r of tool.search_results?.results ?? []) {
          if (!r.url || seen.has(r.url)) continue;
          seen.add(r.url);
          results.push({ title: r.title ?? r.url, url: r.url, snippet: (r.content ?? "").slice(0, 500), date: r.published_date ?? null, source: "" });
        }
      }
      // Links cited in the answer text.
      for (const m of (msg?.content ?? "").matchAll(/\[([^\]]{1,200})\]\((https?:\/\/[^)\s]+)\)/g)) {
        if (!seen.has(m[2])) {
          seen.add(m[2]);
          results.push({ title: m[1], url: m[2], snippet: "", date: null, source: "" });
        }
      }
      // Browser search returns its pages as text in executed_tools[].output: pick out the URLs (with a nearby title if any).
      for (const tool of msg?.executed_tools ?? []) {
        const out = typeof tool.output === "string" ? tool.output : "";
        for (const m of out.matchAll(/(?:【\d+†([^†】\n]{1,200})†[^】]*】\s*|^\s*(?:Title:\s*)?([^\n]{3,200})\n)?[^\S\n]*(?:URL:\s*)?(https?:\/\/[^\s)\]】"'<>]+)/gm)) {
          const url = m[3].replace(/[.,;]+$/, "");
          if (seen.has(url)) continue;
          seen.add(url);
          results.push({ title: (m[1] ?? m[2] ?? "").replace(/【[^】]*】/g, "").trim() || url, url, snippet: "", date: null, source: "" });
        }
      }
      // Bare URLs in the answer, last.
      for (const m of (msg?.content ?? "").matchAll(/https?:\/\/[^\s)\]】"'<>]+/g)) {
        const url = m[0].replace(/[.,;]+$/, "");
        if (seen.has(url)) continue;
        seen.add(url);
        results.push({ title: url, url, snippet: "", date: null, source: "" });
      }
      const summary = (msg?.content ?? "")
        .replace(/【[^】]*】/g, "")
        .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1")
        .slice(0, kind === "ask" ? 4000 : 1500);
      return { results: results.slice(0, 8), usage: { ...usage(body), requests: 1 }, summary } as { results: WebResult[]; usage: { inTokens: number; outTokens: number; requests: number }; summary: string };
    },
  };
}
