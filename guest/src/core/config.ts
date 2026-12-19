import type { Db } from "./types.ts";

export type IntakeMode = "off" | "staging" | "public";
export type DocProvider = "gemini" | "openai" | "none";
export type SearchProvider = "perplexity" | "gemini" | "openai" | "none";

export interface Config {
  idleTimeoutMs: number;
  maxLifetimeMs: number;
  /** Delay between a session ending and the final storage re-sweep that removes its tombstone. */
  purgeGraceMs: number;
  touchThrottleMs: number;
  realIntake: IntakeMode;
  uploadsPaused: boolean;
  providersPaused: boolean;
  demoLiveAi: boolean;
  docProvider: DocProvider;
  searchProvider: SearchProvider;
  geminiModel: string;
  openaiModel: string;
  maxFileBytes: number;
  maxPdfPages: number;
  maxSheets: number;
  maxRowsPerSheet: number;
  maxCells: number;
  maxCsvRows: number;
  maxTextChars: number;
  maxImagePixels: number;
  maxZipEntries: number;
  maxUnzippedBytes: number;
  maxCompressionRatio: number;
  perSession: { documents: number; chat: number; searches: number; exports: number };
  perClientSessionsPerHour: number;
  global: {
    sessionsPerDay: number;
    demoProviderCallsPerDay: number;
    realProviderCallsPerDay: number;
    searchCallsPerDay: number;
    providerBudgetMicroUsdPerDay: number;
    maxActiveSessions: number;
  };
  jobMaxAttempts: number;
  jobLeaseMs: number;
  providerTimeoutMs: number;
  /** Price table used for the server-side spending cap (USD per 1M tokens / per request). */
  prices: { inPerM: number; outPerM: number; searchPerRequest: number };
}

const num = (v: string | undefined, d: number) => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};
const bool = (v: string | undefined, d: boolean) =>
  v === undefined || v === "" ? d : ["1", "true", "yes", "on"].includes(v.toLowerCase());

export function loadConfig(env: Record<string, string | undefined>): Config {
  const intake = (env.REAL_INTAKE ?? "off").toLowerCase();
  const docProvider = (env.DOC_PROVIDER ?? (env.GEMINI_API_KEY ? "gemini" : "none")).toLowerCase();
  const searchProvider = (env.SEARCH_PROVIDER ?? (env.PERPLEXITY_API_KEY ? "perplexity" : "none")).toLowerCase();
  return {
    idleTimeoutMs: num(env.IDLE_TIMEOUT_SECONDS, 15 * 60) * 1000,
    maxLifetimeMs: num(env.MAX_LIFETIME_SECONDS, 60 * 60) * 1000,
    purgeGraceMs: num(env.PURGE_GRACE_SECONDS, 5 * 60) * 1000,
    touchThrottleMs: num(env.TOUCH_THROTTLE_SECONDS, 15) * 1000,
    realIntake: (["off", "staging", "public"].includes(intake) ? intake : "off") as IntakeMode,
    uploadsPaused: bool(env.UPLOADS_PAUSED, false),
    providersPaused: bool(env.PROVIDERS_PAUSED, false),
    demoLiveAi: bool(env.DEMO_LIVE_AI, false),
    docProvider: (["gemini", "openai"].includes(docProvider) ? docProvider : "none") as DocProvider,
    searchProvider: (["perplexity", "gemini", "openai"].includes(searchProvider)
      ? searchProvider
      : "none") as SearchProvider,
    geminiModel: env.GEMINI_MODEL || "gemini-3.6-flash",
    // No default: the operator must name an OpenAI model explicitly to enable that adapter.
    openaiModel: env.OPENAI_MODEL ?? "",
    maxFileBytes: num(env.MAX_FILE_BYTES, 10 * 1024 * 1024),
    maxPdfPages: num(env.MAX_PDF_PAGES, 30),
    maxSheets: num(env.MAX_SHEETS, 10),
    maxRowsPerSheet: num(env.MAX_ROWS_PER_SHEET, 5000),
    maxCells: num(env.MAX_CELLS, 100_000),
    maxCsvRows: num(env.MAX_CSV_ROWS, 20_000),
    maxTextChars: num(env.MAX_TEXT_CHARS, 1_000_000),
    maxImagePixels: num(env.MAX_IMAGE_PIXELS, 40_000_000),
    maxZipEntries: num(env.MAX_ZIP_ENTRIES, 300),
    maxUnzippedBytes: num(env.MAX_UNZIPPED_BYTES, 60 * 1024 * 1024),
    maxCompressionRatio: num(env.MAX_COMPRESSION_RATIO, 200),
    perSession: {
      documents: num(env.SESSION_MAX_DOCUMENTS, 3),
      chat: num(env.SESSION_MAX_CHAT, 20),
      searches: num(env.SESSION_MAX_SEARCHES, 5),
      exports: num(env.SESSION_MAX_EXPORTS, 40),
    },
    perClientSessionsPerHour: num(env.CLIENT_SESSIONS_PER_HOUR, 12),
    global: {
      sessionsPerDay: num(env.GLOBAL_SESSIONS_PER_DAY, 3000),
      demoProviderCallsPerDay: num(env.GLOBAL_DEMO_PROVIDER_CALLS_PER_DAY, 300),
      realProviderCallsPerDay: num(env.GLOBAL_REAL_PROVIDER_CALLS_PER_DAY, 100),
      searchCallsPerDay: num(env.GLOBAL_SEARCH_CALLS_PER_DAY, 100),
      providerBudgetMicroUsdPerDay: Math.round(num(env.DAILY_PROVIDER_BUDGET_USD, 2) * 1_000_000),
      maxActiveSessions: num(env.MAX_ACTIVE_SESSIONS, 500),
    },
    jobMaxAttempts: num(env.JOB_MAX_ATTEMPTS, 2),
    jobLeaseMs: num(env.JOB_LEASE_SECONDS, 180) * 1000,
    providerTimeoutMs: num(env.PROVIDER_TIMEOUT_SECONDS, 120) * 1000,
    prices: {
      inPerM: num(env.PRICE_IN_PER_M_USD, 1.5),
      outPerM: num(env.PRICE_OUT_PER_M_USD, 7.5),
      searchPerRequest: num(env.PRICE_SEARCH_PER_REQUEST_USD, 0.005),
    },
  };
}

/** Operator flags in D1 can only make the service more restrictive than env. */
export async function applyOperatorFlags(cfg: Config, db: Db): Promise<Config> {
  const rows = await db.prepare("SELECT key, value FROM operator_flags").all<{ key: string; value: string }>();
  const flags = new Map(rows.results.map((r) => [r.key, r.value]));
  const on = (k: string) => ["1", "true", "on", "yes"].includes((flags.get(k) ?? "").toLowerCase());
  const out = { ...cfg };
  if (on("uploads_paused")) out.uploadsPaused = true;
  if (on("providers_paused")) out.providersPaused = true;
  if (on("demo_live_ai_off")) out.demoLiveAi = false;
  const intake = flags.get("real_intake");
  const rank: Record<IntakeMode, number> = { off: 0, staging: 1, public: 2 };
  if (intake === "off" || intake === "staging") {
    if (rank[intake] < rank[out.realIntake]) out.realIntake = intake;
  }
  return out;
}
