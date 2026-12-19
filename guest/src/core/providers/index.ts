import type { Config } from "../config.ts";
import type { Deps } from "../types.ts";
import { geminiProvider } from "./gemini.ts";
import { openaiProvider } from "./openai.ts";
import { perplexityProvider } from "./perplexity.ts";
import { fixtureDocProvider, fixtureSearchProvider } from "./fixture.ts";
import type { DocumentProvider, SearchProviderImpl } from "./types.ts";

export interface ProviderOverrides {
  doc?: DocumentProvider | null;
  search?: SearchProviderImpl | null;
}

/** The document provider a new session will be bound to, or null if none is configured. */
export function docProviderFor(cfg: Config, deps: Deps & { providers?: ProviderOverrides }): DocumentProvider | null {
  if (deps.providers && "doc" in deps.providers) return deps.providers.doc ?? null;
  const env = deps.env;
  if (env.DOC_PROVIDER === "fixture" && env.ALLOW_FIXTURE_PROVIDER === "1") return fixtureDocProvider();
  if (cfg.docProvider === "gemini" && env.GEMINI_API_KEY) return geminiProvider(env.GEMINI_API_KEY, cfg.geminiModel, deps.fetch);
  if (cfg.docProvider === "openai" && env.OPENAI_API_KEY && cfg.openaiModel) return openaiProvider(env.OPENAI_API_KEY, cfg.openaiModel, deps.fetch);
  return null;
}

/** Resolve the provider a session was bound to. Returns null rather than substituting another provider. */
export function docProviderById(id: string, cfg: Config, deps: Deps & { providers?: ProviderOverrides }): DocumentProvider | null {
  const p = docProviderFor(cfg, deps);
  return p && p.id === id ? p : null;
}

export function searchProviderFor(cfg: Config, deps: Deps & { providers?: ProviderOverrides }): SearchProviderImpl | null {
  if (deps.providers && "search" in deps.providers) return deps.providers.search ?? null;
  const env = deps.env;
  if (env.SEARCH_PROVIDER === "fixture" && env.ALLOW_FIXTURE_PROVIDER === "1") return fixtureSearchProvider();
  if (cfg.searchProvider === "perplexity" && env.PERPLEXITY_API_KEY) return perplexityProvider(env.PERPLEXITY_API_KEY, deps.fetch);
  if (cfg.searchProvider === "gemini" && env.GEMINI_API_KEY) return geminiProvider(env.GEMINI_API_KEY, cfg.geminiModel, deps.fetch);
  if (cfg.searchProvider === "openai" && env.OPENAI_API_KEY && cfg.openaiModel) return openaiProvider(env.OPENAI_API_KEY, cfg.openaiModel, deps.fetch);
  return null;
}

export const PROVIDER_DISCLOSURE: Record<string, { name: string; docs: string }> = {
  gemini: { name: "Google (Gemini API)", docs: "https://ai.google.dev/gemini-api/terms" },
  openai: { name: "OpenAI (API)", docs: "https://openai.com/policies/row-terms-of-use/" },
  perplexity: { name: "Perplexity (Search API)", docs: "https://www.perplexity.ai/hub/legal/perplexity-api-terms-of-service" },
  fixture: { name: "Local fixture (testing only, no network)", docs: "" },
};
