# Providers: who does what, and what is verified

| Role | Default provider | What it receives | Selection |
|---|---|---|---|
| Document analysis (structured breakdown, OCR of images and scans) | Google Gemini API (`gemini-3.6-flash`, direct REST, no gateway) | PDF and image files inline; parsed text segments for XLSX, CSV and TXT; file name; TAXXY's instructions | `DOC_PROVIDER` per deployment. A session is bound to it at creation. |
| Chat | The same document provider as the session | Extracted fields, parsed or transcribed source text (up to about 120k characters), last 10 messages | Same as above; never a different provider |
| Web search and topic news | Perplexity Search API (staging) | Only the confirmed topic string (3–120 characters), after screening | `SEARCH_PROVIDER` (`perplexity`, `gemini` with grounding, `openai` with web_search, or `none`) |
| Optional alternative document provider | OpenAI Responses API (`store: false`, strict JSON schema) | Same as Gemini | Only if `DOC_PROVIDER=openai`, `OPENAI_API_KEY` and `OPENAI_MODEL` are all set |

**No automatic fallback.** If a session's provider is unavailable, paused or reconfigured, the job or chat fails with a clear message. The document is never resent to another provider. This is tested in `providers.test.ts`.

## Data use and retention (from official documentation, 2026-12-19)

**Google Gemini API.**

- On the pricing page, "Used to improve our products" is **Yes** for the free tier and **No** for the paid tier.
- Google's abuse-monitoring policy says it retains prompts, context and outputs for **55 days** to detect policy violations, and that those logs aren't used for training.
- Project "Logs and datasets" logging is **on by default** for generateContent in projects created on or after 2026-10-26. Default retention is 55 days (configurable to 7/14/28/55). Sharing for training is opt-in.
- **Action:** turn logging off in AI Studio for the TAXXY project. *Not verified here: no account access.*

**Perplexity API.**

- The FAQ says Perplexity does not use API customer content to train models.
- Retention depends on API, model and account configuration, and Zero Data Retention is not the default.
- Hosting is on AWS in North America.
- *The configured account's retention setting is unverified.*

**OpenAI API.**

- API data isn't used for training unless the customer opts in.
- Abuse-monitoring logs are kept up to 30 days by default. Zero Data Retention and Modified Abuse Monitoring require approval.
- TAXXY sends `store: false`.
- *Unverified for any account.*

TAXXY presents none of these settings as a privacy guarantee. The Privacy notice states the provider's retention as the provider's own policy.

## Verification status

| Path | Fixture-verified (request shape, parsing, errors) | Live-verified |
|---|---|---|
| Gemini analysis (`generateContent`, `responseJsonSchema`, `inlineData`) | ✅ | ❌ no key or network access |
| Gemini streamed chat (`streamGenerateContent?alt=sse`) | ✅ | ❌ |
| Gemini OCR of the receipt image | ✅ request shape; precomputed transcription used in demo | ❌ |
| OpenAI analysis and streamed chat (Responses API) | ✅ | ❌ |
| Perplexity Search API (`POST /search`, recency filter) | ✅ | ❌ |
| Gemini / OpenAI web search adapters | Code present; not fixture-tested beyond error classification | ❌ |

**First live check.** Run on staging with real keys before enabling `DEMO_LIVE_AI` in production. Upload each sample and confirm:

- Gemini accepts `responseJsonSchema` with the `["string","null"]` and `anyOf` constructs used here (otherwise switch to `responseSchema`).
- The returned quotes verify.
- Usage metadata is recorded.
