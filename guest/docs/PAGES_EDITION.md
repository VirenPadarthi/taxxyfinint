# TAXXY on GitHub Pages (browser-only edition)

This is the edition to publish. The Cloudflare backend in this folder remains as an optional "server edition"; it is not needed for GitHub Pages.

## How it works

- **Hosting.** GitHub Pages serves static files only: HTML, CSS and one JavaScript bundle (`_site/`, built by `scripts/build-pages.mjs`). There is no TAXXY server, database, account, cookie or analytics.
- **Documents.** Files are parsed in the visitor's browser with the same parsers as the server edition (PDF text layer, XLSX, CSV, TXT, images). They are held only in the tab's memory.
- **AI.** Visitors paste their own free API keys in Settings. Keys stay in tab memory, and the browser sends each one only to its own provider.

| Content | Provider |
|---|---|
| Visitor's own documents, questions about them, web search | **Groq** (`openai/gpt-oss-120b` for text, `qwen/qwen3.8-27b` for photos, `openai/gpt-oss-120b` with the `browser_search` tool for web search) |
| Synthetic samples only | **Gemini** (`gemini-3.6-flash`), if a Gemini key is set |
| Anything, with no key | Labelled precomputed results for the samples; uploads are checked but not analysed |

Uploaded documents are **never** sent to Gemini, because Google uses free-tier content to improve its products. Models can be changed in Settings → Models.

**Session end.** The session ends when the visitor clicks *End session and delete data*, closes or reloads the tab, leaves the page (including a back/forward-cache restore), after 15 minutes idle, or after 60 minutes. Ending aborts in-flight requests, zeroes file buffers and drops every reference, keys included.

**Content Security Policy.** It's set with a `<meta>` tag. The page may connect only to `api.groq.com` and `generativelanguage.googleapis.com`; there are no inline scripts and no third-party scripts. GitHub Pages can't send headers such as `frame-ancestors`, so the app refuses to run inside another site's frame.

## No backend, no embedded keys

The GitHub Pages build is fully static: no relay, no redirect, no server and no API key in the published files. Without a key, visitors can explore the four synthetic samples with labelled precomputed results. Live analysis, chat and web search run only with a key the visitor enters in Settings, which stays in the tab's memory for that session. The Content Security Policy only allows connections to `api.groq.com` and `generativelanguage.googleapis.com`.

**Ask anything** (with a Groq key): general questions without a document, such as "What's the latest news on Google?". It uses `openai/gpt-oss-120b` with Groq's built-in `browser_search` tool; Groq retired its `groq/compound` models in 2026. Questions are screened first: emails, SSN/EIN/IBAN-like strings, long numbers and values copied from loaded documents are refused before anything is sent. Money amounts are allowed in general questions. Chat answers render Markdown tables, bold, italics and lists.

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

- **Browser access unverified.** Direct browser calls to Groq and Gemini could not be tested from this workspace, which has no internet access to those hosts. If either provider refuses browser requests, visitors see the "Couldn't reach …" message. The fix then would be a small proxy, which is a different hosting choice.
- **Free-tier limits** belong to each visitor's own key and vary by model (some Gemini free-tier models allow very few requests per day).
- **Groq data handling** is governed by the visitor's Groq account. Groq's terms say it doesn't train on API inputs, and zero data retention can be switched on in Groq's Data Controls.
- **Scanned PDFs** can't be read with Groq, because its models take text and images, not PDF files. Visitors are told to upload a photo or screenshot instead.
- **Web search on Groq** (`browser_search` on GPT-OSS) hasn't been verified on a free key; if Groq refuses, the visitor sees the provider's message.
