# Questions for a qualified attorney (and separately for a security reviewer)

These questions are tied to how TAXXY actually works:

- Anonymous browser sessions.
- Files on Cloudflare R2 and D1 (US company, global network).
- Analysis by Google's Gemini API (paid tier), optionally OpenAI.
- Web search via Perplexity (topic only).
- Deletion within minutes of a session ending, with the exceptions listed in the Privacy notice.
- Intended users: individuals and small businesses looking at their own invoices, statements, receipts and spreadsheets.
- No payments today.

This is not a compliance checklist, and no disclaimer prevents claims.

## Priority 1 — before accepting any real documents

1. **Role and applicable law.** Given where you live and who can reach the site, which privacy laws apply? For example US state laws, GDPR or UK GDPR if EU or UK visitors can use it, or Canada's PIPEDA. Does anonymity (no accounts) change that analysis?
2. **Financial data rules.** Does processing third-party bank statements, tax forms or invoices for anonymous visitors make TAXXY subject to the GLBA Safeguards Rule, FTC Act Section 5 expectations, or state financial-privacy statutes? Does it matter that TAXXY is free and informational?
3. **Sensitive identifiers.** Documents may contain SSNs, EINs, account numbers or health-related expenses. Do any state laws impose specific handling, notice or breach obligations for these data types, even for minutes-long storage?
4. **Provider terms.**
   - Do the Gemini API Additional Terms (paid services, prohibited uses, the 18+ requirement, data handling) permit an anonymous public tool like this?
   - Are Google's, Perplexity's and Cloudflare's data processing terms sufficient, and do you need to accept DPAs in each console?
   - If EU or UK visitors can reach the site, is "paid services only" required?
5. **Disclosure adequacy.** Do the upload disclosure, Privacy notice and in-app "what you'll lose" text adequately describe:
   - the cross-border transfer,
   - Google's 55-day abuse-monitoring retention,
   - D1's 30-day encrypted history and metadata?
   Is checkbox acknowledgement enough?
6. **No-advice positioning.** Is the "informational tool, not tax/legal/financial advice" framing appropriate for answers such as "is the sales tax calculated correctly"? Are there state rules on unauthorised practice (for example tax preparation) that limit what the assistant may say?
7. **Breach response.** With no contact details for users, what notification obligations remain if a session's data were exposed, and how would you meet them?

## Priority 2 — before publishing the showcase

8. **Terms gaps.** Warranty disclaimer, limitation of liability, governing law and venue, and consumer-law carve-outs (the Terms has placeholders).
9. **Open-source licence.** The repository has no LICENSE file, so it is not open source in the legal sense. Which licence should apply? Are there obligations from the original Lovable template or the UI components it used (shadcn/ui, Radix, MIT-licensed)?
10. **Security research.** Is the safe-harbour wording on `/security` appropriate for your jurisdiction?
11. **Synthetic data.** Confirm the sample names (Northwind Design Studio, Harbor Cafe, Corner Market and others) raise no trademark concerns, or rename them.

## Priority 3 — before adding payments or accounts

12. Payment processing, PCI scope (use a hosted checkout), refund and consumer-protection terms, tax collection.
13. If accounts are added: record retention schedule, data subject request process, age verification.

## Questions for a separate security review (not legal)

- **Parser review and fuzzing:** the hand-written PDF and XLSX parsers and the bounded inflate. Consider isolating parsing in a separate Worker, or a container with no bindings.
- **Penetration test** of session isolation, upload handling and the cron cleanup path on staging.
- **Workers Logs and Cloudflare Analytics:** confirm what Cloudflare itself records for these routes, and set retention.
- **Key handling:** should the per-session data key move from R2 to a dedicated KMS, and should cleanup be backed by an independent audit job?
- **Abuse:** WAF and Turnstile on session creation for the public demo, and monitoring for quota exhaustion.
