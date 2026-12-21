# TAXXY on GitHub Pages (browser-only edition)

This is the edition to publish. The Cloudflare backend in this folder remains as an optional "server edition"; it is not needed for GitHub Pages.

## How it works

- **Hosting.** GitHub Pages serves static files only: HTML, CSS and one JavaScript bundle (`_site/`, built by `scripts/build-pages.mjs`). There is no TAXXY server, database, account, cookie or analytics.
- **Documents.** Files are parsed in the visitor's browser with the same parsers as the server edition (PDF text layer, XLSX, CSV, TXT, images). They are held only in the tab's memory.
- **AI.** Visitors paste their own free API keys in Settings. Keys stay in tab memory, and the browser sends each one only to its own provider.

| Content | Provider |
|---|---|
| Visitor's own documents, questions about them, web search | **Groq** (`openai/gpt-oss-120b` for text, `qwen/qwen3.8-27b` for photos, `groq/compound-mini` for search) |
| Synthetic samples only | **Gemini** (`gemini-3.6-flash`), if a Gemini key is set |
| Anything, with no key | Labelled precomputed results for the samples; uploads are checked but not analysed |

Uploaded documents are **never** sent to Gemini, because Google uses free-tier content to improve its products. Models can be changed in Settings → Models.

**Session end.** The session ends when the visitor clicks *End session and delete data*, closes or reloads the tab, leaves the page (including a back/forward-cache restore), after 15 minutes idle, or after 60 minutes. Ending aborts in-flight requests, zeroes file buffers and drops every reference, keys included.

**Content Security Policy.** It's set with a `<meta>` tag. The page may connect only to `api.groq.com` and `generativelanguage.googleapis.com`; there are no inline scripts and no third-party scripts. GitHub Pages can't send headers such as `frame-ancestors`, so the app refuses to run inside another site's frame.

## Shared connection (no key needed)

GitHub Pages can't hold a secret, so a tiny relay in the Lovable app does: `src/routes/api/guest-ai.ts` (logic in `src/lib/guest-relay.server.ts`, tests in `guest/test/relay.test.ts`). It reads `GROQ_API_KEY` from Lovable Cloud → Secrets and forwards a narrow subset of Groq's chat-completions API.

- Only `https://virenpadarthi.github.io` may call it (add more with the `GUEST_ALLOWED_ORIGINS` secret, comma-separated).
- Only TAXXY's three Groq models; text and inline PNG/JPEG/WebP images only; 5 MB per request; at most 6,000 output tokens.
- Per-visitor (40 requests per 10 minutes) and per-server-instance (1,500 per hour) limits, kept in memory. Groq's own free-tier limits are the hard cap behind them.
- No logging or storage of content. Groq auth failures are reported as "TAXXY's shared connection isn't working", never as the visitor's key.
- A visitor's own Groq key always bypasses the relay. Samples stay precomputed (to save the shared quota) unless the visitor adds a key.

To switch it on, put the relay's address in `guest/relay.json` (`https://<published-lovable-app>/api/guest-ai`). The build adds it to the page and to the Content Security Policy. Leave it empty to go back to bring-your-own-key.

**Ask anything.** With any Groq connection, visitors can ask general questions without a document (for example "What's the latest news on Google?"). These go to `groq/compound-mini`, which can search the web, and come back with sources. Questions are screened first: emails, SSN/EIN/IBAN-like strings, long numbers and values copied from loaded documents are refused before anything is sent. Money amounts are allowed in general questions.

## Error handling (what visitors see)

Every failure appears in the same alert box:

- a plain title,
- what happened,
- what to do next,
- **Retry** and/or **Open settings** buttons where they help,
- a **Details** section with the error code, a 6-character reference and the provider's own short message.

No document content ever appears in errors.

**Covered cases.**

- **File problems:** too large, wrong type, corrupt, macros, scripts, encryption, ZIP bombs, non-UTF-8, scanned PDF without a text layer.
- **Missing keys:** no Groq key for an upload, chat or search.
- **Provider problems:**
  - rejected key (401/403)
  - free-tier rate limit (429)
  - request too large (413)
  - model not available (404)
  - provider outage (5xx)
  - timeout (120 s)
  - network, CORS or extension block
  - unreadable model output
  - declined request
- **Limits:** session caps on documents, questions and searches.
- **Blocked search topic:** the list of reasons is shown.
- **Connectivity:** an offline banner appears and clears automatically.
- **Unexpected bugs:** script errors and unhandled promise rejections show a dismissible "Something went wrong" banner. A panel that fails to render shows an error in its place instead of a blank area.

The server edition returns the same style of JSON errors, and now includes a reference code on unexpected 500s that matches its log line.

## Deploy

1. Push the repository (including `.github/workflows/pages.yml`) to GitHub.
2. In the repository, go to **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. The workflow type-checks, runs the tests, builds `_site/` and publishes it. The site URL will be `https://virenpadarthi.github.io/taxxyfinint/` (or your custom domain).

**Optional:** add a custom domain from your Student Pack in Settings → Pages.

## Limits and honest caveats

- **Shared connection limits.** Everyone shares the operator's free Groq quota. When it runs out, visitors see "TAXXY is busy right now" with Retry, and the option to add their own key.
- **Browser access unverified.** Direct browser calls to Groq and Gemini could not be tested from this workspace, which has no internet access to those hosts. If either provider refuses browser requests, visitors see the "Couldn't reach …" message. The fix then would be a small proxy, which is a different hosting choice.
- **Free-tier limits** belong to each visitor's own key and vary by model (some Gemini free-tier models allow very few requests per day).
- **Groq data handling** is governed by the visitor's Groq account. Groq's terms say it doesn't train on API inputs, and zero data retention can be switched on in Groq's Data Controls.
- **Scanned PDFs** can't be read with Groq, because its models take text and images, not PDF files. Visitors are told to upload a photo or screenshot instead.
- **Web search on Groq** (`groq/compound`) is listed at $5 per 1,000 searches on paid plans. Whether it is included on a free key isn't stated; if Groq refuses, the visitor sees the provider's message.
