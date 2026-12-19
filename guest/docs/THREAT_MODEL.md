# TAXXY guest app — threat model

**Scope.** This covers the no-login guest app in `guest/`.

**Assets.** Uploaded financial documents, text and values derived from them, questions and answers, confirmed search topics, the session credential, and the operator's provider budget.

**Data flow.**

1. The browser (credential held in memory only) calls the Worker API.
2. The Worker stores the file in R2 under `s/<session>/` and the rows in D1, encrypted with the session key from `s/<session>/key`.
3. A Queue job claims the document. It parses locally, then sends either the file (PDF/image) or the parsed text (XLSX/CSV/TXT) to the session's document provider.
4. It verifies the result and writes it in one transaction, guarded on the session still being active.
5. Chat sends the extracted context to the same provider.
6. Search sends only the confirmed topic to the search provider.
7. The cron sweep (every minute) expires sessions, destroys the key, deletes objects and rows, and re-dispatches stuck jobs.

| # | Threat | Control implemented | Verified by | Residual risk |
|---|---|---|---|---|
| 1 | **Guest-session access.** Guessing or stealing another visitor's session; IDOR via document, source or job IDs | 256-bit random bearer credential in the `Authorization` header only, never in a cookie, URL or storage. The server stores SHA-256 only. Every query is scoped by `session_id` from the credential, and IDs alone grant nothing. Revoke and expiry null the stored hash. | `isolation.test.ts`, `session.test.ts`, e2e "no credential in storage/URL" | XSS in the page could read the in-memory credential; mitigated by strict CSP and no `innerHTML`. A shoulder-surfer with devtools could copy it during the session. |
| 2 | **Reuse after end.** Reload, back/forward cache, copied URL, crash | Memory-only credential. `pagehide` sends a best-effort end; `pageshow{persisted}` hides content and checks the server first. Idle and absolute deadlines are enforced per request and by cron. | e2e reload / new-tab / back-forward / killed-browser steps, `session.test.ts` | Browser-specific bfcache behaviour could not be forced in testing; the handler logic was tested with synthetic events. |
| 3 | **Uploads and parsers.** Malicious PDF/XLSX, decompression bombs, XXE, macros, polyglots, oversized files | Byte sniffing plus extension agreement. Size limit of 10 MB. Page, sheet, row and cell caps. Bounded streaming inflate with ratio and total caps. DTD/ENTITY rejection, no XML entity expansion. Macro and ActiveX rejection. PDF `/JavaScript`, `/Launch`, `/EmbeddedFile` and encryption rejection (object streams included). Formulas never evaluated. PDFs never rendered. | `files.test.ts` (17 hostile fixtures) | Parsers are hand-written. They run in the Worker isolate (no FS or process access, CPU-limited), not a separate sandbox. No antivirus scanning. |
| 4 | **File delivery** | Originals are served only to the owning session, as `application/octet-stream` attachments with `CSP: sandbox`. Image previews are raster-only and fetched with the credential into a `blob:` URL. SVG is not accepted. | `files.test.ts`, `isolation.test.ts` | — |
| 5 | **AI provider disclosure** | One provider per session, named before start. No automatic fallback to a second provider. Text formats send parsed text only. The search provider receives only the confirmed topic, screened for document values and identifiers. | `providers.test.ts`, `jobs.test.ts` (search screening, no fallback) | Provider-side retention (abuse logs) is outside TAXXY's control. Google's project "Logs and datasets" setting must be verified in the account; this was not done here. |
| 6 | **Prompt injection** | Document text sits between delimiters and is labelled untrusted. The model has no tools, no URLs to fetch and no actions. Output is schema-validated and clamped. Every "document" value is re-checked against TAXXY-parsed text, and every calculation is recomputed. Citations are filtered to known refs. Output is rendered as text nodes. | `providers.test.ts` (hostile fields, fabricated quote, bad maths), `injection.txt` fixture | A model can still word an answer misleadingly. The chat is labelled as cited, informational output. |
| 7 | **Abuse and spending** | Per-client (HMAC of IP + day) session limit, global sessions per day, maximum active sessions, per-session document/question/search caps, separate demo and real daily call buckets, a daily estimated-spend cap, and operator pause flags in D1. | `intake.test.ts` | A distributed attacker can exhaust daily quotas, which turns the public demo into precomputed mode. Add Cloudflare WAF rate limiting. The spend estimate depends on the configured prices and can overshoot by the calls already in flight. |
| 8 | **Logging and telemetry** | Events contain names and counts only: no content, prompts, credentials or IPs. Provider errors are mapped to generic codes. No analytics or third-party error reporting. | `jobs.test.ts` "logs never contain…" | Cloudflare's own request logs (method, path, status) exist. Paths contain no secrets. |
| 9 | **Deletion and retention** | Revoke → cancel jobs → destroy key → delete objects → delete rows → re-list. Retry with back-off. Tombstone and final re-sweep after 5 minutes. R2 lifecycle backstop of 1 day. Guarded writes stop a running job from restoring data. Crypto-shredding addresses D1 Time Travel (30 days). | `session.test.ts` (partial failure, late write), `jobs.test.ts` (revoke mid-job), crypto-shredding test | D1 history keeps non-content metadata (statuses, sizes, doc types, timestamps) for up to 30 days. A provider call already in flight when the session ends can't be recalled; its result is discarded. |
| 10 | **Web and CSRF** | Strict CSP (`script-src 'self'`, no inline), `frame-ancestors 'none'`, nosniff, COOP/CORP, HSTS. Origin and `Sec-Fetch-Site` checks on state-changing calls. Bearer auth means no ambient credentials. | `isolation.test.ts`, e2e headers and CSP-violation check | — |
| 11 | **Secrets** | Keys are only Worker secrets; `.dev.vars` is gitignored. The original repo's `.env` holds only Supabase *publishable* keys, which are public by design. | Repo scan (see `TEST_REPORT.md`) | Git history was not available in the ZIP and was not scanned. |

**Priorities that shaped the implementation.**

1. Server-side session scoping and expiry (1, 2).
2. Deletion with crypto-shredding (9).
3. Upload hardening (3).
4. Provider minimisation and no fallback (5).
5. Quotas and kill switches (7).
6. Injection containment (6).
