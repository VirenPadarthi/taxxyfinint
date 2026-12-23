// One place that turns every failure into something a visitor can act on.
// Messages never include document content. Provider "detail" is the provider's
// own short error text, shown because the visitor owns the key it refers to.

import { HttpError } from "../core/types.ts";
import { ProviderError } from "../core/providers/types.ts";

export interface FriendlyError {
  code: string;
  title: string;
  message: string;
  /** What the visitor can do next. */
  hint?: string;
  retryable: boolean;
  /** Short reference for reporting (no content). */
  ref: string;
  detail?: string;
}

export function newRef(): string {
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(36).padStart(2, "0")).join("").slice(0, 6).toUpperCase();
}

const P = (provider: string) => (provider === "groq" ? "Groq" : provider === "gemini" ? "Google Gemini" : "the AI service");

/** Optional wording for a provider route the base app doesn't know about (used by add-ons). */
export interface ProviderWording {
  name: string;
  messages: Record<string, Omit<FriendlyError, "code" | "ref" | "retryable">>;
}

const PROVIDER: Record<string, (p: string) => Omit<FriendlyError, "code" | "ref" | "retryable">> = {
  provider_auth: (p) => ({ title: `${p} rejected the API key`, message: `The key you entered for ${p} wasn't accepted.`, hint: "Check the key in Settings (no spaces), or create a new free key." }),
  provider_rate_limited: (p) => ({ title: `${p} free-tier limit reached`, message: `${p} is limiting requests on this key right now.`, hint: "Wait a minute and try again. Free tiers also have daily limits that reset the next day." }),
  provider_too_large: (p) => ({ title: "Too much text for this model", message: `${p} said the request was too large for your key's limits.`, hint: "Try a shorter document or a smaller page range." }),
  provider_unavailable: (p) => ({ title: `${p} is having problems`, message: `${p} didn't complete the request.`, hint: "Try again in a moment." }),
  provider_timeout: (p) => ({ title: "That took too long", message: `${p} didn't answer in time, so TAXXY stopped waiting.`, hint: "Try again. Large documents take longer." }),
  provider_network: (p) => ({
    title: `Couldn't reach ${p}`,
    message: `Your browser couldn't connect to ${p}. You may be offline, or a browser extension, network filter or the service itself blocked the request.`,
    hint: "Check your connection and try again. If it keeps failing, the service may not accept requests from browsers.",
  }),
  provider_bad_output: (p) => ({ title: "The answer came back unusable", message: `${p} returned something TAXXY couldn't read as a breakdown.`, hint: "Try again; results vary between attempts." }),
  provider_blocked: (p) => ({ title: "Request declined", message: `${p} declined to process this document.` }),
  provider_rejected: (p) => ({ title: `${p} rejected the request`, message: `${p} returned an error for this request.`, hint: "If a model name was changed in Settings, check it exists." }),
  provider_model_unavailable: (p) => ({ title: "Model not available", message: `${p} doesn't offer the selected model on your key.`, hint: "Pick another model in Settings." }),
  scanned_pdf_unsupported: () => ({
    title: "Scanned PDFs can't be read here",
    message: "This PDF has no text layer, and the free Groq models can only read text and images, not PDF files.",
    hint: "Take a screenshot or photo of the page and upload it as PNG or JPEG instead.",
  }),
};

const LOCAL: Record<string, Omit<FriendlyError, "code" | "ref" | "retryable">> = {
  needs_groq_key: { title: "Add a free Groq key to analyse your own files", message: "Your own documents are only ever sent to Groq, which says it doesn't train on API data.", hint: "Open Settings, paste a Groq key, then press Retry." },
  needs_key_for_chat: { title: "Live questions need a key", message: "Without an API key you can only use the suggested questions on the samples.", hint: "Add a Groq or Gemini key in Settings." },
  needs_groq_for_search: { title: "Web search needs a Groq key", message: "Search runs through Groq's built-in web search. Gemini's free tier doesn't include it.", hint: "Add a Groq key in Settings." },
  live_chat_off: { title: "Pick a suggested question", message: "Free-form questions need an API key." },
  quota_exceeded: { title: "Limit reached", message: "This session has reached one of its limits." },
  offline: { title: "You're offline", message: "TAXXY can still show what's already on screen, but it can't reach the AI service.", hint: "Reconnect and try again." },
  reader_unavailable: { title: "The PDF reader didn't load", message: "TAXXY's PDF reader couldn't start in this browser.", hint: "Check your connection and reload the page (this ends the session)." },
  ocr_unavailable: { title: "Text recognition (OCR) isn't available here" , message: "TAXXY couldn't start OCR in this browser, so it can't read scans or photos. Text PDFs, spreadsheets, CSVs and text files still work.", hint: "Try a recent version of Chrome, Edge, Firefox or Safari." },
  news_busy: { title: "The news service is busy", message: "TAXXY's free news source allows only a few searches at a time.", hint: "Wait about 10 seconds and press Retry." },
  news_unreachable: { title: "Couldn't reach the news service", message: "Your browser couldn't connect to the news source. You may be offline, or a network filter or ad blocker blocked it.", hint: "Check your connection and press Retry." },
  news_unavailable: { title: "The news service isn't answering", message: "The free news source had a problem.", hint: "Try again in a minute." },
  bad_topic: { title: "Try a more specific question", message: "Ask about a company, person or topic, for example “What's the latest news about Google?”." },
  internal: { title: "Something went wrong", message: "TAXXY hit an unexpected problem. Your documents are still only in this tab.", hint: "Try again. If it keeps happening, reload the page (this ends the session)." },
};

export function toFriendly(e: unknown, provider = "", wording?: ProviderWording): FriendlyError {
  const ref = newRef();
  if (e instanceof ProviderError) {
    const name = wording ? wording.name : P(provider);
    const f = wording?.messages[e.code] ?? (PROVIDER[e.code] ?? PROVIDER.provider_rejected)(name);
    return { code: e.code, ref, retryable: e.retryable || e.code === "provider_auth", detail: e.detail, ...f };
  }
  if (e instanceof HttpError) {
    const known = LOCAL[e.code];
    // File-validation errors already carry precise, safe wording.
    return { code: e.code, ref, retryable: e.status >= 500 || e.status === 429 || e.code.startsWith("needs_"), title: known?.title ?? "That didn't work", message: e.code === "bad_topic" ? e.publicMessage : (known?.message ?? e.publicMessage), hint: known?.hint };
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { code: "offline", ref, retryable: true, ...LOCAL.offline };
  return { code: "internal", ref, retryable: true, ...LOCAL.internal };
}

export function localError(code: keyof typeof LOCAL | string, status = 400): HttpError {
  return new HttpError(status, code, LOCAL[code]?.message ?? "That didn't work.");
}
