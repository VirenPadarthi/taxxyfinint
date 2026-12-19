# Before enabling public real-document intake (`REAL_INTAKE=public`)

Keep `REAL_INTAKE=off` in production until every item below is done and you have reviewed the evidence.

## Evidence still needed (staging, synthetic fixtures)

1. **Live Gemini runs** on all four samples and the hostile fixtures:
   - Structured output is accepted.
   - Quotes verify.
   - Receipt OCR works.
   - Token usage is recorded against the cap.
2. **Real Cloudflare runs:**
   - Queue consumer processes jobs.
   - Cron expires sessions and deletes data within about 1 minute (record the measured times).
   - R2 lifecycle rule is active.
   - The dead-letter queue stays empty.
3. A `wrangler tail` sample showing only TAXXY event lines, with no content.

## Open issues

### Security

- Hand-written parsers run in the API isolate. Get an external review or fuzzing, or move parsing to a separate Worker with no bindings.
- No malware scanning. Originals are only ever served back to the same session as attachments.
- No independent penetration test or certification.

### Privacy and retention

- Google keeps prompts and responses for 55 days for abuse monitoring.
- AI Studio "Logs and datasets" must be verified as off.
- D1's 30-day history holds encrypted content and plaintext metadata (status, document type, sizes, timestamps).
- Workers Logs retention must be confirmed.

### Legal

- Attorney review of Privacy, Terms, upload disclosure and provider DPAs (`ATTORNEY_QUESTIONS.md` priority 1).
- Choose a LICENSE.
- Fill every [BRACKET] placeholder.

### Operational

- Set a Cloudflare Workers spending limit.
- Add a WAF rate-limit rule (consider Turnstile on session start).
- Set a non-zero `GLOBAL_REAL_PROVIDER_CALLS_PER_DAY` with its own budget.
- Set up alerting when daily quotas are exhausted.
- Publish a monitored security contact.
