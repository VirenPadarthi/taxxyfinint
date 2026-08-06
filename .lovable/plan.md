# TAXXY — Financial Intelligence Workspace

A premium, restrained financial workspace: real accounts, real file storage, real document extraction. First pass focuses on Hero, Dashboard and Upload, with the rest scaffolded as real (not fake) screens.

## Visual identity

- **Background**: a slow, organic metallic wash — deep ocean blue → deep sea moss → muted golden green → champagne gold → rose gold → warm ivory silver. Rendered as layered, very low-opacity radial fields drifting over 60–90s, plus a soft moving key light. Never above ~6% contrast against the surface; the interface always reads first.
- **Surfaces**: near-neutral ivory/graphite cards floating on the wash. Very soft shadows, generous radius, hairline borders.
- **Typography**: SF Pro Display → Inter fallback. Large editorial headings, wide leading, tight tracking on display sizes.
- **Motion**: fade, slide, scale, stagger. Short durations, easing curves borrowed from Apple. Nothing bounces.
- **Language**: never "AI". Processing states read *Analyzing… / Structuring… / Organizing… / Preparing workspace…*

## Navigation

Sticky rounded left rail, icons only, labels revealed on hover: Dashboard, Upload, Documents, Extracted Data, Workspaces, Reports, Search, History, Settings, Profile. On mobile it becomes a native-feeling bottom bar with a sheet for overflow.

## Screens in this pass

**Hero (public `/`)** — full first screen. "Financial Intelligence. Without the Busywork." with the subheading, and two actions: Upload Document, Explore Demo. Signed-in visitors get a Dashboard link instead of sign-in.

**Auth** — email/password plus Google sign-in, styled to match.

**Dashboard** — Documents Processed, Current Workspaces, Extraction Accuracy, Recent Activity, Reports Generated. Animated counters, cards lift on hover, skeletons while loading, considered empty states for new accounts.

**Upload** — large drag-and-drop zone accepting PDF, CSV, Excel, images, receipts, invoices, tax documents, contracts, statements. Apple-style thin progress, per-file status moving through Uploading → Analyzing → Structuring → Ready.

**Extraction** — each processed document produces structured fields grouped into Income, Expenses, Taxes, Assets, Liabilities, Dates, Vendors, Clients, Payments, with quiet confidence indicators.

**Documents / Viewer** — list plus a resizable split view: original on the left, structured data on the right, in-document search.

Workspaces, Reports, Search, History, Settings and Profile ship as real but lighter screens in this pass, deepened next.

## Backend

Lovable Cloud provides accounts, file storage and the database.

- `profiles` — display name, avatar, linked to the account.
- `workspaces` — name, color, owner; `workspace_members` for sharing.
- `documents` — file reference, type, size, status, workspace.
- `extractions` — structured field rows per document with category and confidence.
- `activity` — timeline events for History and Recent Activity.
- `reports` — generated summaries and export records.

Every table is row-level secured to the owner or workspace member.

## Extraction

Uploaded files land in private storage. A server function reads the document (PDF text, spreadsheet rows, or the image itself) and returns a strict schema of financial fields — amounts, dates, vendors, clients, tax lines, totals — with per-field confidence. Results are written to `extractions` and the document flips to Ready. Failures surface as a calm retryable state, never a raw error.

## Technical notes

- TanStack Start, file-based routes; public `/` and `/auth`, everything else under the authenticated layout.
- Extraction and all model calls run in server functions via the Lovable AI gateway; no keys or prompts reach the browser.
- Background wash is CSS-only (no canvas, no WebGL) and respects `prefers-reduced-motion`.
- Design tokens live in `src/styles.css`; no hardcoded colors in components.
- Route-level code splitting, lazy viewer, deferred document previews.

## Not in this pass

Report PDF/Excel generation, workspace member invitations, and billing.
