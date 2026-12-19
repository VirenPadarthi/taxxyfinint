# Costs, limits and spending controls

Prices were checked against provider documentation on 2026-12-19. Re-check them before approving spend. Estimates are not quotes.

## Fixed and platform costs (Cloudflare)

| Item | Included | Over that |
|---|---|---|
| Workers Paid plan | **$5 / month minimum**; 10M requests and 30M CPU-ms per month; static asset requests free | $0.30 per M requests, $0.02 per M CPU-ms |
| D1 | 25B rows read, 50M rows written, 5 GB per month (Paid) | $0.001 per M reads, $1.00 per M writes, $0.75 per GB-month |
| R2 (Standard) | 10 GB-month, 1M Class A, 10M Class B per month; egress free; deletes free | $0.015 per GB-month, $4.50 per M Class A, $0.36 per M Class B |
| Queues | 1M operations per month (Paid); 10k per day on Free | $0.40 per M operations |
| Cron triggers | No per-trigger charge (counted as requests) | — |

At portfolio traffic, TAXXY's storage is near zero because everything is deleted within minutes, so the expected platform bill is **$5 / month**. A Workers spending limit can block new invocations above a threshold you choose.

## Usage costs (AI and search)

| Provider | Price used for the cap | Notes |
|---|---|---|
| Gemini 3.6 Flash (paid tier) | $0.75 in / $3.75 out per M tokens through 2026-12-31; **$1.50 / $7.50 from 2027-01-01** | The cap uses the 2027 prices. Thinking tokens are billed as output. Do not use the free tier: Google's pricing page says free-tier content is used to improve its products. |
| Gemini grounding with Google Search (optional alternative search) | 5,000 prompts per month free across Gemini 3, then $14 per 1,000 | Not enabled by default |
| Perplexity Search API | $5.00 per 1,000 requests ($1.00 with fast search) | Staging default for web and news |
| OpenAI | Depends on the model you configure | Disabled unless `OPENAI_MODEL` and a key are set |
| Parsing (PDF text, XLSX, CSV) | Worker CPU only | No separate service |
| OCR (images, scanned PDFs) | Part of the Gemini analysis call (image tokens) | No separate OCR provider |

These per-action figures are rough estimates at 2027 prices, before measuring real token counts:

| Action | Approximate tokens | Approximate cost |
|---|---|---|
| Analysis of a 2-page PDF | ~3k in, ~1.5k out | **~$0.016** |
| Analysis of a large workbook | ~30k in | ~$0.06 |
| One chat answer | ~5–30k in, ~400 out | **$0.01–0.05** |
| One web search | — | **$0.005** |
| A full live demo session (1 analysis, 3 questions, 1 search) | — | **about $0.05–0.20** |

## Configured hard controls (server-side)

| Control | Production | Staging |
|---|---|---|
| `DAILY_PROVIDER_BUDGET_USD` (estimated spend, checked before every provider call) | $1.00 | $0.50 |
| Demo provider calls per day | 150 | 30 |
| Real-document provider calls per day | 0 (intake off) | 30 |
| Search calls per day | 50 (search provider `none`) | 20 |
| Sessions per day / active sessions / per-client per hour | 3000 / 300 / 12 | 200 / 20 / 12 |
| Per session | 3 documents, 20 questions, 5 searches, 40 exports | same |
| Kill switches (D1 flags) | `providers_paused`, `uploads_paused`, `demo_live_ai_off`, `real_intake=off` | same |

**Worst-case monthly AI spend** with these settings is about **$31 in production** ($1/day). Add your own provider-side caps:

- Perplexity uses prepaid credits.
- Google Cloud budgets alert but do **not** hard-stop. Use a prepaid balance if your account offers one.

When a provider is paused or the cap is reached:

- Samples show labelled precomputed results.
- Suggested questions keep their precomputed answers.
- Free-form chat and uploads fail with a clear message.

## Approval needed before any charge

1. Cloudflare Workers Paid ($5/month).
2. A Gemini paid-tier key (pay as you go).
3. Perplexity API credits (if web search should be live).
4. Turning on `DEMO_LIVE_AI=1` in production.
