// Google Gemini adapter (direct REST, no SDK, no third-party gateway).
// Endpoint shapes follow the public generateContent / streamGenerateContent API.

import { ANALYSIS_JSON_SCHEMA, ANALYSIS_SYSTEM, analysisUserText } from "./prompts.ts";
import {
  classifyFetchError,
  classifyHttp,
  providerErrorDetail,
  parseJsonLoose,
  ProviderError,
  sseData,
  validateAnalysis,
  type DocumentProvider,
  type SearchProviderImpl,
  type Usage,
  type WebResult,
} from "./types.ts";
import { toBase64 } from "../util.ts";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    finishReason?: string;
    groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] };
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  promptFeedback?: { blockReason?: string };
}

function usageOf(r: GeminiResponse): Usage {
  return {
    inTokens: r.usageMetadata?.promptTokenCount ?? 0,
    outTokens: (r.usageMetadata?.candidatesTokenCount ?? 0) + (r.usageMetadata?.thoughtsTokenCount ?? 0),
  };
}

function textOf(r: GeminiResponse): string {
  return (r.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
}

export function geminiProvider(apiKey: string, model: string, fetchImpl: typeof fetch): DocumentProvider & SearchProviderImpl {
  const call = async (path: string, body: unknown, signal: AbortSignal) => {
    let res: Response;
    try {
      res = await fetchImpl(`${BASE}/${encodeURIComponent(model)}:${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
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
    id: "gemini",
    label: "Google Gemini API",
    model,
    async analyze(input) {
      const parts: unknown[] = [
        {
          text: analysisUserText({
            name: input.name,
            kind: input.kind,
            segments: input.segments,
            refPrefix: input.refPrefix,
            hasFile: !!input.file,
          }),
        },
      ];
      if (input.file) parts.push({ inlineData: { mimeType: input.mime, data: toBase64(input.file) } });
      const res = await call(
        "generateContent",
        {
          systemInstruction: { parts: [{ text: ANALYSIS_SYSTEM }] },
          contents: [{ role: "user", parts }],
          generationConfig: {
            responseMimeType: "application/json",
            responseJsonSchema: ANALYSIS_JSON_SCHEMA,
            temperature: 0.1,
          },
        },
        input.signal,
      );
      let body: GeminiResponse;
      try {
        body = (await res.json()) as GeminiResponse;
      } catch (e) {
        throw classifyFetchError(e, input.signal);
      }
      if (body.promptFeedback?.blockReason) throw new ProviderError("provider_blocked", false, false);
      return { analysis: validateAnalysis(parseJsonLoose(textOf(body))), usage: usageOf(body) };
    },
    async *chat(input) {
      const res = await call(
        "streamGenerateContent?alt=sse",
        {
          systemInstruction: { parts: [{ text: input.system }] },
          contents: input.history.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
          generationConfig: { temperature: 0.2, maxOutputTokens: 1500 },
        },
        input.signal,
      );
      let last: GeminiResponse | null = null;
      try {
        for await (const data of sseData(res.body!)) {
          const chunk = JSON.parse(data) as GeminiResponse;
          last = chunk;
          const t = textOf(chunk);
          if (t) yield { delta: t };
        }
      } catch (e) {
        throw classifyFetchError(e, input.signal);
      }
      if (last) yield { usage: usageOf(last) };
    },
    async search({ topic, kind, signal }) {
      const prompt =
        kind === "news"
          ? `Find recent news (past few weeks) about: ${topic}. List the key developments briefly.`
          : `Search the web for: ${topic}. Summarise the key facts briefly.`;
      const res = await call(
        "generateContent",
        { contents: [{ role: "user", parts: [{ text: prompt }] }], tools: [{ google_search: {} }] },
        signal,
      );
      const body = (await res.json()) as GeminiResponse;
      const chunks = body.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const results: WebResult[] = chunks
        .map((c) => c.web)
        .filter((w): w is { uri: string; title?: string } => !!w?.uri)
        .slice(0, 8)
        .map((w) => ({ title: w.title ?? w.uri, url: w.uri, snippet: "", date: null, source: w.title ?? "" }));
      const summary = textOf(body);
      if (results[0] && summary) results[0].snippet = summary.slice(0, 600);
      return { results, usage: { ...usageOf(body), requests: 1 } };
    },
  };
}
