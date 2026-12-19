# Verification report — 2026-12-19

**Environment.** Linux, Node 22.23, Chrome via Playwright 1.63, TypeScript 7.0, esbuild 0.28, ESLint 9. No npm registry access, no Cloudflare account, no provider API keys.

## Summary

| Check | Result | How |
|---|---|---|
| Install | ⚠️ Not run | npm registry unreachable from the workspace. The guest app has **zero runtime dependencies**; dev tooling came from preinstalled copies. |
| Type-check | ✅ | `tsc` strict on `src`, `test` and the web client |
| Lint | ✅ partial | ESLint (local config: no `innerHTML`, no storage, no cookies, no eval) on emitted `web/app.js`, the e2e suite and scripts. The TypeScript ESLint config is included but needs `npm install`. Prettier not run. |
| Production build | ✅ | `esbuild` bundle `dist/worker.js` (≈200 KB, no `node:` imports), and the bundle exercised by `test/worker-bundle.test.ts` |
| Migrations | ✅ local | `migrations/0001_init.sql` applied to SQLite in every test. ❌ Not applied to D1 (no account). |
| Seed data | ✅ | `scripts/make_samples.py` regenerates samples. CSV and PDF are byte-identical on rerun; XLSX differs only in workbook metadata timestamps. The seed test re-verifies every precomputed field against the actual files. |
| Unit and integration | ✅ **37/37** | `node --test test/*.test.ts` |
| Browser (real Chrome) | ✅ **19/19** | `node test/e2e/browser.e2e.mjs` against two local servers (normal and shortened timeouts) |
| Deployed site | ❌ Not deployed | Blocked on account access and publication approval |

## Live provider tests vs fixture tests vs blocked

- **Live provider calls: none.** No keys, and the workspace network can't reach Google, OpenAI or Perplexity.
- **Fixture tests (recorded-shape responses):**
  - Gemini analysis, streamed chat and error classification.
  - OpenAI Responses analysis and streamed chat.
  - Perplexity Search.
  - The full Gemini path inside the app with a fake network.
- **Fixture provider (deterministic local heuristic):** used in the browser "live" staging flow and in pipeline tests. It is labelled "Local fixture" in the UI.
- **Blocked:**
  - Live Gemini (including OCR of the receipt and the scanned-PDF transcription path).
  - Live Perplexity and OpenAI.
  - Cloudflare D1, R2, Queues and Cron on real infrastructure; `wrangler dev` (workerd).
  - Google AI Studio logging setting; Workers Logs retention.

## File formats

| Format | Evidence |
|---|---|
| Text PDF (2 pages) | Local text layer per page. Key lines match `pdftotext`; page attribution is checked. |
| Multi-sheet XLSX | Every cell compared with `openpyxl` (data_only): identical. Dates converted, Unicode and entities preserved, formulas not evaluated, empty sheet handled. |
| CSV | RFC 4180 quoting and embedded newlines. Non-UTF-8 is rejected. |
| PNG receipt | Accepted and previewed (sandboxed). Text comes from the provider's transcription: precomputed in the demo; **live OCR unverified**. |
| TXT | Accepted, segmented by lines |
| Rejected (17 hostile fixtures) | Truncated PDF, fake PDF, PDF with JavaScript, encrypted PDF, binary `.txt`, Latin-1 CSV, legacy `.xls`, SVG, PDF renamed `.png`, garbage `.xlsx`, macro workbook, `.xlsm`, 200 MB ZIP bomb, XXE, empty file, oversize file, `.zip` |

## Session, isolation and deletion (selected results)

**Two independent sessions.** Each reads its own records. Every cross-session ID access to documents, original files, previews, sources, chat history, search history and exports was denied. Neither session can end the other's.

**Credential denials** (missing, malformed, unknown, expired, revoked) all return 401 `session_invalid`.

**Timeouts.**

- Idle and absolute limits are enforced on every request.
- Polling (GET requests) does not extend the idle timer.
- Keepalive never extends a session past its absolute limit.

**Deletion behaviour.**

| Scenario | Result |
|---|---|
| Ending while a job is mid-provider-call | The result is discarded (`job_result_discarded`); nothing is restored. |
| Backend restart | A job with an expired lease is re-dispatched by the sweeper, completes once, and is marked `outcome_uncertain`. The dead worker's lease can no longer write. |
| Duplicate dispatches | No effect |
| Repeated end-session requests | Always 200; idempotent |
| Partial deletion failure (simulated storage outage) | Access revoked immediately; deletion retried with back-off and completed |
| Late object written after revocation | Removed by the final re-sweep |
| Crypto-shredding | Plaintext is absent from every document-derived DB column. After the session ends, the key object is gone and old ciphertext can't be decrypted. |

**Measured in the browser** (8-second idle timeout, sweep every 2 seconds):

- Tab close: the session was revoked within 0.5 s via the `pagehide` keepalive request.
- Killed browser process (no end request reached the server): the credential was rejected 0.0–0.2 s after the idle deadline, and the stored objects were gone 0.8–2.0 s after it.

**Production configuration:** 15-minute idle, 60-minute maximum, cron every minute.

| Event | Expected timing |
|---|---|
| Access ends | Immediately at the deadline (enforced on every request) |
| Deletion runs | At the next cron run, normally within about 60 s |
| Tombstone removal | 5 minutes later |
| R2 lifecycle backstop | 1 day |

Cloudflare cron timing was not measured, because nothing was deployed.

**Browser behaviour.**

| Scenario | Result |
|---|---|
| Reload | Old credential rejected; landing page shown |
| Copied URL or new tab | Fresh landing page; the original session is unaffected |
| Back/forward (`navigation.type = back_forward`) | Chrome re-loaded the page rather than restoring it from bfcache (`no-store` plus the `beforeunload` handler). The landing page was shown and the session had already been ended by `pagehide`. |
| bfcache restore path | Exercised with synthetic `pagehide`/`pageshow{persisted}` events: content is hidden before the server check, then the ended screen is shown. **Real bfcache restoration could not be forced.** Safari and Firefox behaviour was not tested. |
| Ending while offline | Local access is cleared. The message explains server-side expiry, and the server expired the session on its own. |

## Security, abuse and logs

- **Headers:** CSP, nosniff, frame-ancestors/XFO, COOP/CORP, HSTS and `no-store` on HTML, JS, CSS and API. No cookies. No CSP violations in Chrome.
- **Cross-site requests:** POSTs with a foreign `Origin` or `Sec-Fetch-Site: cross-site` are rejected.
- **Quotas:** per-client session limit (keyed by HMAC, never the raw IP), per-session document and question caps, active-session cap and daily spend cap all hold. Samples fall back to labelled precomputed results; uploads fail visibly.
- **Operator flags** (`real_intake=off`, `providers_paused`, `uploads_paused`) take effect on the next request, block storage writes and provider calls, and stop already-queued jobs.
- **Exports:** CSV and XLSX neutralise formula injection, and the XLSX opens in `openpyxl` with no formulas.
- **Logs:** a test confirmed that document text, file names, questions, credentials and client IPs never appear in logged events.

## Accessibility and mobile

- Every form control has a label.
- Keyboard-only start works; tabs support arrow keys; the source dialog closes on Esc and returns focus.
- An `aria-live` region announces status.
- At 390×844 there is no horizontal overflow, and the export and end controls are reachable.

**Not done:** screen-reader testing, automated axe audit, and contrast measurement.

## Repository checks

- **Secret scan** of the working tree (API key, private key and JWT patterns): no secrets. The original `.env` holds only Supabase **publishable** keys, which are intended to be public, so no rotation is needed. Consider removing `.env` from version control anyway.
- **Git history not scanned:** the ZIP had no `.git`. Run `gitleaks detect` on the real repository.
- **Licence:** the repository has **no LICENSE file**. The guest app adds no third-party runtime code or assets; `favicon.ico` comes from the original repository.

## Addendum — GitHub Pages edition (same day)

| Check | Result |
|---|---|
| Type-check (browser bundle, no Node types) | ✅ `tsc -p tsconfig.pages.json` |
| Bundle | ✅ `_site/app.js` ≈147 KB minified. No `node:` imports and no storage or cookie APIs in the bundle. |
| Engine tests | ✅ 6/6 (`test/browser-engine.test.ts`): routing (uploads → Groq only, never Gemini), no-key behaviour, scanned PDF, image → vision model, nine error types with provider detail and reference, retry, search screening (only the topic is sent), export from memory, wipe aborts in-flight requests and zeroes buffers |
| Browser tests (real Chrome, served under `/taxxyfinint/` like github.io, provider endpoints intercepted) | ✅ 15/15 (`test/e2e/pages.e2e.mjs`): CSP blocks other hosts, labels, precomputed demo, missing-key → settings → Retry → live, 401, blocked network, 429, streamed chat and chat-error retry, blocked/allowed search, export, offline banner, global error banner, no storage, end/reload/new tab, idle timeout with a fake clock, frame refusal, mobile |
| Full unit suite after the changes | ✅ 43 tests (server edition and Pages edition together) |
| Server-edition browser suite after the shared CSS and error changes | ✅ 19/19 |
| **Live Groq or Gemini calls from a browser** | ❌ Not possible from this workspace. Browser access is unverified for both providers. |
