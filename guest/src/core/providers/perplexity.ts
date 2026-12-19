// Perplexity Search API adapter: raw ranked web results with dates. It receives
// only the visitor-confirmed topic string, never document content.

import { classifyFetchError, classifyHttp, providerErrorDetail, type SearchProviderImpl, type WebResult } from "./types.ts";

const URL_SEARCH = "https://api.perplexity.ai/search";

export function perplexityProvider(apiKey: string, fetchImpl: typeof fetch): SearchProviderImpl {
  return {
    id: "perplexity",
    label: "Perplexity Search API",
    async search({ topic, kind, signal }) {
      let res: Response;
      try {
        res = await fetchImpl(URL_SEARCH, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            query: topic,
            max_results: 8,
            max_tokens_per_page: 220,
            ...(kind === "news" ? { search_recency_filter: "week" } : {}),
          }),
          signal,
        });
      } catch (e) {
        throw classifyFetchError(e, signal);
      }
      if (!res.ok) {
        throw classifyHttp(res.status, await providerErrorDetail(res));
      }
      const body = (await res.json()) as { results?: { title?: string; url?: string; snippet?: string; date?: string; last_updated?: string }[] };
      const results: WebResult[] = (body.results ?? [])
        .filter((r) => typeof r.url === "string")
        .map((r) => ({
          title: r.title ?? r.url!,
          url: r.url!,
          snippet: (r.snippet ?? "").slice(0, 700),
          date: r.date ?? r.last_updated ?? null,
          source: "",
        }));
      return { results, usage: { inTokens: 0, outTokens: 0, requests: 1 } };
    },
  };
}
