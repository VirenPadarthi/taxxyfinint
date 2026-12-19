// Optional OpenAI adapter (Responses API). Selected only by operator config for a
// whole deployment; never used as an automatic fallback for another provider.

import { ANALYSIS_JSON_SCHEMA, ANALYSIS_SYSTEM, analysisUserText } from "./prompts.ts";
import {
  classifyFetchError,
  classifyHttp,
  providerErrorDetail,
  parseJsonLoose,
  sseData,
  validateAnalysis,
  type DocumentProvider,
  type SearchProviderImpl,
  type Usage,
  type WebResult,
} from "./types.ts";
import { toBase64 } from "../util.ts";

const URL_RESPONSES = "https://api.openai.com/v1/responses";

interface OAIResponse {
  output?: {
    type?: string;
    content?: { type?: string; text?: string; annotations?: { type?: string; url?: string; title?: string }[] }[];
  }[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

const usageOf = (r: OAIResponse): Usage => ({ inTokens: r.usage?.input_tokens ?? 0, outTokens: r.usage?.output_tokens ?? 0 });
const textOf = (r: OAIResponse) =>
  (r.output ?? [])
    .flatMap((o) => o.content ?? [])
    .filter((c) => c.type === "output_text")
    .map((c) => c.text ?? "")
    .join("");

export function openaiProvider(apiKey: string, model: string, fetchImpl: typeof fetch): DocumentProvider & SearchProviderImpl {
  const post = async (body: unknown, signal: AbortSignal) => {
    let res: Response;
    try {
      res = await fetchImpl(URL_RESPONSES, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        // store:false: do not keep the response as retrievable application state.
        body: JSON.stringify({ ...(body as object), store: false }),
        signal,
      });
    } catch (e) {
      throw classifyFetchError(e, signal);
    }
    if (!res.ok) {
      throw classifyHttp(res.status, await providerErrorDetail(res));
    }
    return res;
  };
  return {
    id: "openai",
    label: "OpenAI API",
    model,
    async analyze(input) {
      const content: unknown[] = [
        {
          type: "input_text",
          text: analysisUserText({ name: input.name, kind: input.kind, segments: input.segments, refPrefix: input.refPrefix, hasFile: !!input.file }),
        },
      ];
      if (input.file && input.mime === "application/pdf") {
        content.push({ type: "input_file", filename: "document.pdf", file_data: `data:application/pdf;base64,${toBase64(input.file)}` });
      } else if (input.file) {
        content.push({ type: "input_image", image_url: `data:${input.mime};base64,${toBase64(input.file)}` });
      }
      const res = await post(
        {
          model,
          instructions: ANALYSIS_SYSTEM,
          input: [{ role: "user", content }],
          text: { format: { type: "json_schema", name: "taxxy_analysis", schema: ANALYSIS_JSON_SCHEMA, strict: true } },
        },
        input.signal,
      );
      const body = (await res.json()) as OAIResponse;
      return { analysis: validateAnalysis(parseJsonLoose(textOf(body))), usage: usageOf(body) };
    },
    async *chat(input) {
      const res = await post(
        {
          model,
          instructions: input.system,
          input: input.history.map((m) => ({ role: m.role, content: m.content })),
          stream: true,
          max_output_tokens: 1500,
        },
        input.signal,
      );
      let usage: Usage | null = null;
      try {
        for await (const data of sseData(res.body!)) {
          if (data === "[DONE]") break;
          const ev = JSON.parse(data) as { type?: string; delta?: string; response?: OAIResponse };
          if (ev.type === "response.output_text.delta" && ev.delta) yield { delta: ev.delta };
          if (ev.type === "response.completed" && ev.response) usage = usageOf(ev.response);
        }
      } catch (e) {
        throw classifyFetchError(e, input.signal);
      }
      if (usage) yield { usage };
    },
    async search({ topic, kind, signal }) {
      const res = await post(
        {
          model,
          tools: [{ type: "web_search" }],
          input: kind === "news" ? `Recent news about: ${topic}. Cite sources.` : `Search the web: ${topic}. Cite sources.`,
        },
        signal,
      );
      const body = (await res.json()) as OAIResponse;
      const seen = new Set<string>();
      const results: WebResult[] = [];
      for (const c of (body.output ?? []).flatMap((o) => o.content ?? [])) {
        for (const a of c.annotations ?? []) {
          if (a.type === "url_citation" && a.url && !seen.has(a.url)) {
            seen.add(a.url);
            results.push({ title: a.title ?? a.url, url: a.url, snippet: "", date: null, source: "" });
          }
        }
      }
      const summary = textOf(body);
      if (results[0] && summary) results[0].snippet = summary.slice(0, 600);
      return { results: results.slice(0, 8), usage: { ...usageOf(body), requests: 1 } };
    },
  };
}
