// TAXXY guest client. No framework, no third-party scripts, no storage APIs.
// The session credential lives only in this module's memory for this page instance.

type Json = Record<string, unknown>;

interface PublicConfig {
  realIntake: "off" | "staging" | "public";
  uploadsPaused: boolean;
  providersPaused: boolean;
  demoLiveAi: boolean;
  docProvider: { id: string; name: string; model: string; terms: string } | null;
  searchProvider: { id: string; name: string } | null;
  idleTimeoutSeconds: number;
  maxLifetimeSeconds: number;
  limits: { maxFileBytes: number; maxPdfPages: number; documentsPerSession: number; chatPerSession: number; searchesPerSession: number };
  formats: { label: string; ext: string; note: string }[];
  samples: { id: string; name: string; description: string; suggestedQuestions: string[] }[];
  securityContact: string | null;
  cleanup: { sweepIntervalSeconds: number; purgeGraceSeconds: number };
}
interface SessionInfo {
  mode: "demo" | "real";
  provider: string;
  createdAt: number;
  idleExpiresAt: number;
  absoluteExpiresAt: number;
  serverNow: number;
}
interface Doc {
  id: string;
  name: string;
  kind: string;
  status: string;
  error_message: string | null;
  doc_type: string | null;
  summary: string | null;
  result_source: "live" | "precomputed" | null;
  provider: string | null;
  model: string | null;
  text_source: string | null;
  origin: string;
  page_count: number | null;
  sheet_count: number | null;
}
interface Field {
  category: string;
  label: string;
  value: string;
  origin: "document" | "calculated" | "interpretation";
  confidence: number;
  source_ref: string | null;
  quote: string | null;
  verification: string;
  verification_label: string;
  formula: { op: string; inputs: string[] } | null;
  note: string | null;
}
interface ChatMsg {
  role: "user" | "assistant";
  content: string;
  citations: string[];
  result_source: string;
}
interface WebSearch {
  topic: string;
  kind: string;
  provider: string;
  results: { title: string; url: string; snippet: string; date: string | null; source: string }[];
  created_at?: number;
  retrievedAt?: number;
}

// ------------------------------------------------------------------ state
let token: string | null = null;
let config: PublicConfig | null = null;
let session: SessionInfo | null = null;
let skew = 0; // serverNow - Date.now()
let docs: Doc[] = [];
let selected: string | null = null;
let tab: "breakdown" | "ask" | "web" | "export" = "breakdown";
let chat: ChatMsg[] = [];
let searches: WebSearch[] = [];
let pollTimer: number | undefined;
let tickTimer: number | undefined;
let lastKeepalive = 0;
let streaming = false;
const objectUrls: string[] = [];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const view = () => $("view");

// ------------------------------------------------------------------ DOM helper (text only, never innerHTML)
type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Json = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(typeof c === "string" ? document.createTextNode(c) : c);
  return el;
}
/** Drop null/false children before Element.append (which would otherwise insert the text "null"). */
function kids(...c: Child[]): (Node | string)[] {
  return c.filter((x): x is Node | string => x !== null && x !== undefined && x !== false);
}
function announce(msg: string) {
  const live = $("live");
  live.textContent = "";
  setTimeout(() => (live.textContent = msg), 30);
}
function fmtBytes(n: number) {
  return n >= 1048576 ? `${(n / 1048576).toFixed(0)} MB` : `${Math.round(n / 1024)} KB`;
}
function fmtTime(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function fmtCountdown(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
const serverNow = () => Date.now() + skew;

// ------------------------------------------------------------------ API
class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function api(method: string, path: string, opts: { json?: unknown; bytes?: Blob; headers?: Record<string, string>; raw?: boolean } = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.bytes) {
    headers["Content-Type"] = "application/octet-stream";
    body = opts.bytes;
  }
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    throw new ApiError(0, "network", "Can't reach TAXXY. Check your connection and try again.");
  }
  if (!res.ok) {
    let data: { error?: string; message?: string } = {};
    try {
      data = await res.json();
    } catch {
      /* ignore */
    }
    const err = new ApiError(res.status, data.error ?? "error", data.message ?? "Something went wrong.");
    if (res.status === 401 && token) {
      sessionLost("expired");
    }
    throw err;
  }
  return res;
}
const apiJson = async <T>(method: string, path: string, opts?: Parameters<typeof api>[2]) => (await (await api(method, path, opts)).json()) as T;

// ------------------------------------------------------------------ session lifecycle
function setSession(s: SessionInfo) {
  session = s;
  skew = s.serverNow - Date.now();
}

function clearLocal() {
  token = null;
  session = null;
  docs = [];
  chat = [];
  searches = [];
  selected = null;
  tab = "breakdown";
  window.clearInterval(pollTimer);
  window.clearInterval(tickTimer);
  pollTimer = tickTimer = undefined;
  while (objectUrls.length) URL.revokeObjectURL(objectUrls.pop()!);
  $("session-bar").hidden = true;
  $("expiry-warning").hidden = true;
  closeSource();
}

let lostHandled = false;
function sessionLost(reason: "expired" | "left") {
  if (lostHandled) return;
  lostHandled = true;
  const idleAt = session?.idleExpiresAt;
  clearLocal();
  renderEnded(reason === "left" ? "left" : "expired", { idleAt });
}

async function startSession(mode: "demo" | "real", intakeKey?: string) {
  const headers: Record<string, string> = {};
  if (intakeKey) headers["X-Taxxy-Intake-Key"] = intakeKey;
  const out = await apiJson<{ token: string; session: SessionInfo }>("POST", "/api/session", { json: { mode, acceptedDisclosure: true }, headers });
  token = out.token;
  lostHandled = false;
  setSession(out.session);
  lastKeepalive = Date.now();
  $("session-bar").hidden = false;
  $("session-mode").textContent = mode === "demo" ? "Synthetic demo session" : "Document session";
  tickTimer = window.setInterval(tick, 1000);
  tick();
  renderWorkspace();
  announce("Session started. Nothing is saved after you end it.");
}

async function endSession() {
  const dlg = confirmDialog(
    "End session and delete data?",
    [
      "You will lose everything on this screen: your documents, the breakdown, the conversation and any web results.",
      "TAXXY revokes this session immediately and starts deleting its stored files and records.",
      "Files you already downloaded stay on your device. TAXXY can't delete those.",
    ],
    "End session and delete data",
  );
  if (!(await dlg)) return;
  const sentToken = token;
  const idleAt = session?.idleExpiresAt;
  const absAt = session?.absoluteExpiresAt;
  let reached = false;
  try {
    const r = await fetch("/api/session/end", { method: "POST", headers: { Authorization: `Bearer ${sentToken}` }, cache: "no-store", credentials: "omit" });
    reached = r.ok;
  } catch {
    reached = false;
  }
  lostHandled = true;
  clearLocal();
  renderEnded(reached ? "ended" : "offline", { idleAt, absAt });
}

function tick() {
  if (!session || !config) return;
  const now = serverNow();
  const idleLeft = session.idleExpiresAt - now;
  const absLeft = session.absoluteExpiresAt - now;
  const left = Math.min(idleLeft, absLeft);
  $("session-timer").textContent = `Ends after ${fmtCountdown(idleLeft)} idle · by ${fmtTime(session.absoluteExpiresAt - skew)} at the latest`;
  const warn = $("expiry-warning");
  if (left <= 0) {
    // Confirm with the server rather than trusting the local clock.
    api("GET", "/api/session").then(
      async (r) => setSession(((await r.json()) as { session: SessionInfo }).session),
      () => {},
    );
    return;
  }
  if (left <= 120_000) {
    warn.hidden = false;
    const absLimited = absLeft <= idleLeft;
    $("expiry-text").textContent = absLimited
      ? `This session reaches its ${Math.round(config.maxLifetimeSeconds / 60)}-minute limit in ${fmtCountdown(absLeft)}. Download anything you want to keep.`
      : `Your session will end in ${fmtCountdown(idleLeft)} because of inactivity.`;
    ($("stay") as HTMLButtonElement).hidden = absLimited;
  } else warn.hidden = true;
}

async function keepalive(force = false) {
  if (!token || !session) return;
  if (!force && Date.now() - lastKeepalive < 60_000) return;
  lastKeepalive = Date.now();
  try {
    const out = await apiJson<{ session: SessionInfo }>("POST", "/api/session/keepalive", { json: {} });
    setSession(out.session);
    tick();
  } catch {
    /* sessionLost handles 401 */
  }
}

// Leaving the page ends the session (best effort). The server-side deadline is the real guarantee.
window.addEventListener("pagehide", () => {
  if (!token) return;
  document.body.setAttribute("data-locked", "");
  try {
    void fetch("/api/session/end", { method: "POST", keepalive: true, headers: { Authorization: `Bearer ${token}` }, credentials: "omit" });
  } catch {
    /* ignore */
  }
});
window.addEventListener("pageshow", async (e) => {
  if (!e.persisted) return;
  // Restored from the back/forward cache: hide first, then ask the server before showing anything.
  document.body.setAttribute("data-locked", "");
  if (token) {
    let valid = false;
    try {
      const r = await fetch("/api/session", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", credentials: "omit" });
      valid = r.ok;
    } catch {
      valid = false;
    }
    if (valid) {
      // The end request on pagehide did not land; end it now.
      await fetch("/api/session/end", { method: "POST", headers: { Authorization: `Bearer ${token}` }, credentials: "omit" }).catch(() => {});
    }
    lostHandled = false;
    sessionLost("left");
  }
  document.body.removeAttribute("data-locked");
});
window.addEventListener("beforeunload", (e) => {
  if (token && docs.length) {
    e.preventDefault();
    e.returnValue = "";
  }
});
for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, () => void keepalive(), { passive: true });

// ------------------------------------------------------------------ dialogs
function confirmDialog(title: string, lines: string[], confirmLabel: string, danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = h(
      "dialog",
      { "aria-labelledby": "dlg-title" },
      h("h2", { id: "dlg-title" }, title),
      h("ul", { class: "tight" }, ...lines.map((l) => h("li", {}, l))),
      h(
        "div",
        { class: "actions" },
        h("button", { type: "button", class: danger ? "danger" : "primary", onclick: () => close(true) }, confirmLabel),
        h("button", { type: "button", onclick: () => close(false) }, "Cancel"),
      ),
    );
    const close = (v: boolean) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.addEventListener("cancel", () => close(false));
    document.body.append(dlg);
    dlg.showModal();
  });
}

// ------------------------------------------------------------------ views
function lossList(): HTMLElement {
  const c = config!;
  return h(
    "ul",
    { class: "tight" },
    h("li", {}, "No account, email or password. Your session lives only in this browser tab."),
    h("li", {}, `It ends when you click End session, close or reload this tab, leave the page, after ${Math.round(c.idleTimeoutSeconds / 60)} minutes of inactivity, or ${Math.round(c.maxLifetimeSeconds / 60)} minutes after it starts — whichever comes first. You can't reopen it.`),
    h("li", {}, `When it ends, TAXXY deletes the files, extracted data, conversation and web results it stored for the session. Deletion runs on the server about every ${Math.round(c.cleanup.sweepIntervalSeconds)} seconds, with a final storage re-check ${Math.round(c.cleanup.purgeGraceSeconds / 60)} minutes later.`),
    h("li", {}, "Anything you download stays on your device. TAXXY can't delete it."),
    h(
      "li",
      {},
      c.docProvider
        ? `If live analysis runs, document content is processed by ${c.docProvider.name}. That provider keeps its own logs for its own retention period, which TAXXY's deletion does not reach. See the Privacy page.`
        : "Live AI analysis is not configured on this server; samples show labelled precomputed results.",
    ),
  );
}

function renderLanding() {
  const c = config!;
  const v = view();
  v.replaceChildren();
  const demoAck = h("input", { type: "checkbox", id: "ack-demo" }) as HTMLInputElement;
  const demoBtn = h("button", { type: "button", class: "primary", disabled: true }, "Start the synthetic demo") as HTMLButtonElement;
  demoAck.addEventListener("change", () => (demoBtn.disabled = !demoAck.checked));
  demoBtn.addEventListener("click", async () => {
    demoBtn.disabled = true;
    try {
      await startSession("demo");
    } catch (e) {
      showError(v, e);
      demoBtn.disabled = false;
    }
  });

  const realCard = h("section", { class: "card stack", "aria-labelledby": "real-h" }, h("h2", { id: "real-h" }, "Use your own document"));
  if (c.realIntake === "off" || c.uploadsPaused) {
    realCard.append(
      h("p", {}, "Uploading your own financial documents is turned off on this public showcase while the private flow is reviewed."),
      h("p", { class: "muted small" }, "Use the synthetic samples to see the full workflow."),
    );
  } else {
    const ack = h("input", { type: "checkbox", id: "ack-real" }) as HTMLInputElement;
    const btn = h("button", { type: "button", class: "primary", disabled: true }, "Start a document session") as HTMLButtonElement;
    const keyInput = h("input", { type: "text", id: "intake-key", autocomplete: "off", spellcheck: "false" }) as HTMLInputElement;
    ack.addEventListener("change", () => (btn.disabled = !ack.checked));
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await startSession("real", c.realIntake === "staging" ? keyInput.value.trim() : undefined);
      } catch (e) {
        showError(realCard, e);
        btn.disabled = false;
      }
    });
    realCard.append(...kids(
      h("p", {}, `Upload a PDF, image, Excel (.xlsx), CSV or text file up to ${fmtBytes(c.limits.maxFileBytes)}.`),
      c.docProvider
        ? h("p", { class: "notice" }, `Your file (PDFs and images) or its extracted text (spreadsheets, CSV, text) will be sent to ${c.docProvider.name} (${c.docProvider.model}) for analysis.`)
        : h("p", { class: "notice warn" }, "No analysis provider is configured; uploads cannot be analysed."),
      c.realIntake === "staging" ? h("div", {}, h("label", { for: "intake-key" }, "Staging access key"), keyInput) : null,
      h("label", { class: "check" }, ack, h("span", {}, "I understand what is sent, where, and that the session and its data are deleted when it ends.")),
      btn,
    ));
  }

  v.append(
    h(
      "section",
      { class: "hero" },
      h("p", { class: "pill" }, "Open source · No sign-up"),
      h("h1", {}, "Read a financial document, ask about it, then make it disappear."),
      h("p", { class: "lead" }, "TAXXY breaks a document into its figures, shows exactly where each one came from, answers questions with citations, and deletes everything when your session ends."),
    ),
    h(
      "div",
      { class: "grid2" },
      h(
        "section",
        { class: "card stack", "aria-labelledby": "demo-h" },
        h("h2", { id: "demo-h" }, "Try it with synthetic samples"),
        h("p", {}, "An invoice PDF, a three-sheet workbook, a bank-statement CSV and a receipt photo — all invented."),
        h(
          "p",
          { class: c.demoLiveAi ? "notice" : "notice warn" },
          c.demoLiveAi
            ? `Live AI is on for the samples (daily limits apply). Analysis is done by ${c.docProvider?.name}.`
            : "Live AI is off right now. Samples show precomputed results, clearly labelled.",
        ),
        h("h3", {}, "Before you start"),
        lossList(),
        h("label", { class: "check" }, demoAck, h("span", {}, "I've read how this session works.")),
        demoBtn,
      ),
      realCard,
    ),
    h(
      "section",
      { class: "card stack mt" },
      h("h2", {}, "Supported files"),
      h("ul", { class: "tight" }, ...c.formats.map((f) => h("li", {}, h("strong", {}, `${f.label} (${f.ext})`), ` — ${f.note}`))),
    ),
  );
  ($("main") as HTMLElement).focus();
}

function renderEnded(kind: "ended" | "offline" | "expired" | "left", t: { idleAt?: number; absAt?: number } = {}) {
  const c = config!;
  const v = view();
  v.replaceChildren();
  const lines: string[] = [];
  if (kind === "ended") {
    lines.push("Your session was revoked on the server. This tab no longer has access, and the link can't reopen it.");
    lines.push(`TAXXY has started deleting the session's stored files, extracted data, chat and web results. That normally finishes within about ${Math.max(1, Math.round(c.cleanup.sweepIntervalSeconds / 60))} minute; a final storage re-check runs about ${Math.round(c.cleanup.purgeGraceSeconds / 60)} minutes later.`);
  } else if (kind === "offline") {
    lines.push("We couldn't reach TAXXY to confirm the end of your session. Your access from this tab has been removed anyway.");
    lines.push(
      `On the server, the session still expires on its own${t.idleAt ? ` at ${fmtTime(t.idleAt - skew)} (after inactivity)` : ""}${t.absAt ? `, or by ${fmtTime(t.absAt - skew)} at the latest` : ""}, and its data is deleted at the next cleanup run after that.`,
    );
  } else if (kind === "left") {
    lines.push("This session ended when you left or reloaded the page. Its stored data is being deleted.");
  } else {
    lines.push("This session has ended (inactivity, time limit, or it was ended elsewhere). Its stored data is deleted on the server.");
  }
  lines.push("Files you downloaded stay on your device.");
  if (c.docProvider) lines.push(`Copies kept by ${c.docProvider.name} under its own data policy are outside TAXXY's deletion. See the Privacy page.`);
  v.append(
    h(
      "section",
      { class: "card stack", "aria-labelledby": "ended-h" },
      h("h1", { id: "ended-h" }, kind === "ended" ? "Session ended and deletion started" : "Session ended"),
      h("ul", { class: "tight" }, ...lines.map((l) => h("li", {}, l))),
      h("button", { type: "button", class: "primary", onclick: () => renderLanding() }, "Start a new session"),
    ),
  );
  $("main").focus();
  announce("Session ended.");
}

function showError(where: HTMLElement, e: unknown) {
  const msg = e instanceof ApiError ? e.message : "Something went wrong.";
  where.querySelector(".err")?.remove();
  where.append(h("p", { class: "notice bad err", role: "alert" }, msg));
}

// ------------------------------------------------------------------ workspace
const STATUS_TEXT: Record<string, string> = {
  queued: "Waiting…",
  parsing: "Reading the file…",
  analyzing: "Analysing…",
  ready: "Ready",
  failed: "Failed",
  cancelled: "Cancelled",
};

function renderWorkspace() {
  const v = view();
  v.replaceChildren(h("div", { class: "workspace" }, h("aside", { id: "side", class: "card stack", "aria-label": "Documents" }), h("section", { id: "detail", class: "card", "aria-live": "off" })));
  renderSide();
  renderDetail();
  void refreshDocs();
  $("main").focus();
}

function renderSide() {
  const side = $("side");
  if (!side || !session || !config) return;
  side.replaceChildren(h("h2", {}, "Documents"));
  const list = h("ul", { class: "doclist" });
  for (const d of docs) {
    const busy = !["ready", "failed", "cancelled"].includes(d.status);
    list.append(
      h(
        "li",
        { "aria-current": d.id === selected ? "true" : "false" },
        h(
          "button",
          {
            type: "button",
            onclick: () => {
              selected = d.id;
              tab = "breakdown";
              renderSide();
              renderDetail();
            },
          },
          h("strong", {}, d.name),
          h("span", { class: "status" }, d.status === "failed" ? `Failed — ${d.error_message ?? ""}` : (d.error_message && busy ? d.error_message : STATUS_TEXT[d.status] ?? d.status)),
          busy ? h("span", { class: "progress", "aria-hidden": "true" }, h("span", {})) : null,
        ),
      ),
    );
  }
  if (docs.length) side.append(list);
  const remaining = config.limits.documentsPerSession - docs.length;
  if (session.mode === "demo") {
    side.append(h("h3", {}, "Add a synthetic sample"));
    for (const s of config.samples) {
      const used = docs.some((d) => d.name === s.name);
      side.append(
        h(
          "button",
          {
            type: "button",
            class: "sample-btn",
            disabled: used || remaining <= 0,
            onclick: async (ev: Event) => {
              (ev.currentTarget as HTMLButtonElement).disabled = true;
              try {
                const out = await apiJson<{ id: string }>("POST", "/api/documents/sample", { json: { sampleId: s.id } });
                selected = out.id;
                await refreshDocs();
                announce(`${s.name} added. Analysis started.`);
              } catch (e) {
                showError(side, e);
              }
            },
          },
          h("strong", {}, s.name),
          h("br", {}),
          h("span", { class: "small muted" }, s.description),
        ),
      );
    }
  } else {
    const input = h("input", { type: "file", id: "file", accept: ".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.csv,.txt", class: "sr-only" }) as HTMLInputElement;
    const zone = h(
      "div",
      { class: "dropzone" },
      h("p", {}, "Drop a file here or"),
      h("label", { for: "file", class: "button file-btn" }, "Choose a file"),
      input,
      h("p", { class: "small muted" }, `PDF, PNG, JPEG, WebP, XLSX, CSV, TXT · up to ${fmtBytes(config.limits.maxFileBytes)} · ${remaining} left this session`),
      config.docProvider ? h("p", { class: "small" }, `Sent to ${config.docProvider.name} for analysis.`) : null,
    );
    const upload = async (file: File) => {
      if (file.size > config!.limits.maxFileBytes) return showError(side, new ApiError(413, "too_large", "That file is larger than TAXXY accepts."));
      zone.setAttribute("aria-busy", "true");
      announce(`Uploading ${file.name}…`);
      try {
        const out = await apiJson<{ id: string }>("POST", "/api/documents", { bytes: file, headers: { "X-File-Name": encodeURIComponent(file.name) } });
        selected = out.id;
        await refreshDocs();
        announce(`${file.name} uploaded. Analysis started.`);
      } catch (e) {
        showError(side, e);
        announce(e instanceof ApiError ? e.message : "Upload failed.");
      } finally {
        zone.removeAttribute("aria-busy");
      }
    };
    input.addEventListener("change", () => input.files?.[0] && upload(input.files[0]));
    zone.addEventListener("dragover", (e) => {
      e.preventDefault();
      zone.classList.add("over");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("over");
      const f = e.dataTransfer?.files?.[0];
      if (f) void upload(f);
    });
    if (remaining > 0 && !config.uploadsPaused) side.append(zone);
  }
}

async function refreshDocs() {
  if (!token) return;
  try {
    const out = await apiJson<{ documents: Doc[] }>("GET", "/api/documents");
    const before = JSON.stringify(docs.map((d) => [d.id, d.status]));
    docs = out.documents;
    if (!selected && docs.length) selected = docs[0].id;
    const changed = before !== JSON.stringify(docs.map((d) => [d.id, d.status]));
    if (changed) {
      renderSide();
      renderDetail();
      for (const d of docs) if (d.status === "ready" && before.includes(`"${d.id}","`) && !before.includes(`"${d.id}","ready"`)) announce(`${d.name} is ready.`);
    }
    const busy = docs.some((d) => !["ready", "failed", "cancelled"].includes(d.status));
    if (busy && !pollTimer) pollTimer = window.setInterval(refreshDocs, 1500);
    if (!busy && pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = undefined;
    }
  } catch {
    /* 401 handled centrally */
  }
}

function renderDetail() {
  const el = $("detail");
  if (!el) return;
  const d = docs.find((x) => x.id === selected);
  if (!d) {
    el.replaceChildren(h("h2", {}, "Start by adding a document"), h("p", { class: "muted" }, session?.mode === "demo" ? "Pick a synthetic sample on the left." : "Upload a file on the left."));
    return;
  }
  const tabs: [typeof tab, string][] = [
    ["breakdown", "Breakdown"],
    ["ask", "Ask"],
    ["web", "Web & news"],
    ["export", "Export"],
  ];
  const tabBar = h("div", { class: "tabs", role: "tablist", "aria-label": "Document views" });
  tabs.forEach(([id, label]) =>
    tabBar.append(
      h(
        "button",
        {
          type: "button",
          role: "tab",
          id: `tab-${id}`,
          "aria-selected": String(tab === id),
          "aria-controls": "panel",
          tabindex: tab === id ? "0" : "-1",
          onclick: () => {
            tab = id;
            renderDetail();
            ($(`tab-${id}`) as HTMLElement)?.focus();
          },
          onkeydown: (e: KeyboardEvent) => {
            const i = tabs.findIndex(([t]) => t === tab);
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              tab = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length][0];
              renderDetail();
              ($(`tab-${tab}`) as HTMLElement)?.focus();
            }
          },
        },
        label,
      ),
    ),
  );
  const panel = h("div", { id: "panel", role: "tabpanel", "aria-labelledby": `tab-${tab}` });
  el.replaceChildren(h("h2", { class: "flush" }, d.name), tabBar, panel);
  if (tab === "breakdown") void renderBreakdown(panel, d);
  if (tab === "ask") void renderAsk(panel);
  if (tab === "web") void renderWeb(panel, d);
  if (tab === "export") renderExport(panel);
}

const ORIGIN_BADGE: Record<string, [string, string]> = {
  document: ["From document", "b-doc"],
  calculated: ["Calculated", "b-calc"],
  interpretation: ["Interpretation", "b-interp"],
};
const WARN_VERIFICATIONS = new Set(["quote_not_found", "value_not_in_quote", "no_source", "recompute_mismatch", "not_recomputable"]);

async function renderBreakdown(panel: HTMLElement, d: Doc) {
  if (d.status === "failed") {
    panel.append(h("p", { class: "notice bad", role: "alert" }, d.error_message ?? "Processing failed."));
    return;
  }
  if (d.status !== "ready") {
    panel.append(h("p", { "aria-busy": "true" }, STATUS_TEXT[d.status] ?? "Working…"), h("div", { class: "progress" }, h("span", {})));
    return;
  }
  const detail = await apiJson<{ document: Doc; fields: Field[]; gaps: { item: string; reason: string }[]; sources: { ref: string; label: string; origin: string }[] }>("GET", `/api/documents/${d.id}`);
  const doc = detail.document;
  panel.replaceChildren();
  const provenance =
    doc.result_source === "precomputed"
      ? h("p", { class: "notice warn" }, h("span", { class: "badge b-pre" }, "Precomputed"), " This is a stored result for a synthetic sample, not a live analysis. TAXXY still re-checked every quote and calculation below against the file.")
      : h("p", { class: "notice" }, `Live analysis by ${doc.provider === "gemini" ? "Google Gemini" : doc.provider === "openai" ? "OpenAI" : doc.provider ?? "provider"}${doc.model ? ` (${doc.model})` : ""}. TAXXY re-checked each quote and calculation.`);
  panel.append(...kids(
    h("p", {}, h("strong", {}, doc.doc_type ?? "Document"), doc.page_count ? ` · ${doc.page_count} page(s)` : "", doc.sheet_count ? ` · ${doc.sheet_count} sheet(s)` : ""),
    provenance,
    doc.summary ? h("p", {}, doc.summary) : null,
    doc.text_source === "model_transcription"
      ? h("p", { class: "notice warn small" }, "This file had no text layer, so its text comes from the provider's transcription (OCR). Matches against it are not independent checks.")
      : null,
  ));
  if (doc.kind === "image") {
    try {
      const blob = await (await api("GET", `/api/documents/${d.id}/preview`)).blob();
      const url = URL.createObjectURL(blob);
      objectUrls.push(url);
      panel.append(h("details", {}, h("summary", {}, "Show the image"), h("img", { src: url, alt: `Uploaded image ${doc.name}`, class: "preview-img" })));
    } catch {
      /* ignore preview failure */
    }
  }
  const table = h("table", { class: "fields" }, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Item"), h("th", { scope: "col" }, "Value"), h("th", { scope: "col" }, "Where it came from"), h("th", { scope: "col" }, "Check"))));
  const tbody = h("tbody", {});
  for (const f of detail.fields) {
    const [olabel, ocls] = ORIGIN_BADGE[f.origin] ?? [f.origin, "b-interp"];
    const vcls = WARN_VERIFICATIONS.has(f.verification) ? "b-bad" : f.verification === "found_in_transcription" ? "b-warn" : f.verification === "interpretation" ? "b-interp" : "b-doc";
    tbody.append(
      h(
        "tr",
        {},
        h("td", {}, f.label, f.note ? h("div", { class: "small muted" }, f.note) : null),
        h("td", { class: "value" }, f.value),
        h(
          "td",
          {},
          h("span", { class: `badge ${ocls}` }, olabel),
          " ",
          f.source_ref ? h("button", { type: "button", class: "cite", onclick: (e: Event) => openSource(f.source_ref!, f.quote ?? f.value, e.currentTarget as HTMLElement), "aria-label": `Open source ${f.source_ref}` }, f.source_ref) : null,
          f.formula ? h("div", { class: "small muted" }, `${f.formula.op}(${f.formula.inputs.join(", ")})`) : null,
        ),
        h("td", {}, h("span", { class: `badge ${vcls}` }, f.verification_label)),
      ),
    );
  }
  table.append(tbody);
  panel.append(table);
  if (detail.gaps.length) {
    panel.append(h("h3", {}, "Not in the document"), h("ul", { class: "tight" }, ...detail.gaps.map((g) => h("li", {}, h("strong", {}, g.item), ` — ${g.reason}`))));
  }
}

// ------------------------------------------------------------------ source viewer
let lastFocus: HTMLElement | null = null;
function closeSource() {
  document.getElementById("source-panel")?.remove();
  lastFocus?.focus();
  lastFocus = null;
}
async function openSource(ref: string, highlight: string, opener: HTMLElement) {
  closeSource();
  lastFocus = opener;
  let src: { ref: string; label: string; origin: string; text: string; document_name: string };
  try {
    src = (await apiJson<{ source: typeof src }>("GET", `/api/sources/${encodeURIComponent(ref)}`)).source;
  } catch {
    return;
  }
  const pre = h("pre", { tabindex: "0" });
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
  // Highlight the cited text (whitespace-insensitive) without using innerHTML.
  const text = src.text;
  const map: number[] = [];
  let flat = "";
  for (let i = 0; i < text.length; i++) {
    const ch = /\s/.test(text[i]) ? " " : text[i].toLowerCase();
    if (ch === " " && flat.endsWith(" ")) continue;
    flat += ch;
    map.push(i);
  }
  const needle = norm(highlight).trim();
  const at = needle ? flat.indexOf(needle) : -1;
  if (at >= 0) {
    const start = map[at];
    const end = map[at + needle.length - 1] + 1;
    pre.append(text.slice(0, start), h("mark", {}, text.slice(start, end)), text.slice(end));
  } else pre.append(text);
  const close = h("button", { type: "button", onclick: closeSource }, "Close");
  const panel = h(
    "div",
    { id: "source-panel", class: "source-panel", role: "dialog", "aria-modal": "true", "aria-labelledby": "src-h" },
    h(
      "header",
      {},
      h("div", {}, h("strong", { id: "src-h" }, `${src.ref} · ${src.label}`), h("div", { class: "small muted" }, src.document_name), h("span", { class: `badge ${src.origin === "parsed" ? "b-doc" : "b-warn"}` }, src.origin === "parsed" ? "Text read by TAXXY from the file" : "Provider transcription (OCR) — not independently checked")),
      close,
    ),
    pre,
  );
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSource();
  });
  document.body.append(panel);
  close.focus();
  pre.querySelector("mark")?.scrollIntoView({ block: "center" });
}

// ------------------------------------------------------------------ chat
function renderMarkdownLite(text: string): HTMLElement {
  const wrap = h("div", {});
  const inline = (s: string, into: HTMLElement) => {
    const re = /\*\*([^*]+)\*\*|\[([A-Z]\d{1,4})\]/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      into.append(s.slice(last, m.index));
      if (m[1]) into.append(h("strong", {}, m[1]));
      else {
        const ref = m[2];
        into.append(h("button", { type: "button", class: "cite", "aria-label": `Open source ${ref}`, onclick: (e: Event) => openSource(ref, "", e.currentTarget as HTMLElement) }, ref));
      }
      last = re.lastIndex;
    }
    into.append(s.slice(last));
  };
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split("\n");
    if (lines.every((l) => /^\s*([-*]|\d+\.)\s+/.test(l))) {
      const ul = h("ul", { class: "tight" });
      for (const l of lines) {
        const li = h("li", {});
        inline(l.replace(/^\s*([-*]|\d+\.)\s+/, ""), li);
        ul.append(li);
      }
      wrap.append(ul);
    } else {
      const p = h("p", {});
      lines.forEach((l, i) => {
        if (i) p.append(h("br", {}));
        inline(l.replace(/^#+\s*/, ""), p);
      });
      wrap.append(p);
    }
  }
  return wrap;
}

function msgEl(m: ChatMsg): HTMLElement {
  const el = h("div", { class: `msg ${m.role}` });
  if (m.role === "user") el.append(m.content);
  else {
    el.append(renderMarkdownLite(m.content));
    el.append(h("div", { class: "meta" }, m.result_source === "precomputed" ? "Precomputed answer (synthetic demo)" : "Live answer · cites your document only"));
  }
  return el;
}

async function renderAsk(panel: HTMLElement) {
  const ready = docs.some((d) => d.status === "ready");
  try {
    chat = (await apiJson<{ messages: ChatMsg[] }>("GET", "/api/chat")).messages;
  } catch {
    return;
  }
  const log = h("div", { class: "chat-log", role: "log", "aria-live": "polite", "aria-label": "Conversation" }, ...chat.map(msgEl));
  const input = h("textarea", { id: "q", maxlength: "2000", rows: "2", placeholder: "Ask about your documents…" }) as HTMLTextAreaElement;
  const send = h("button", { type: "submit", class: "primary" }, "Ask") as HTMLButtonElement;
  const form = h("form", { class: "stack" }, h("label", { for: "q" }, "Your question"), input, h("div", { class: "actions" }, send));
  const suggestions = h("div", { class: "suggestions" });
  for (const s of config!.samples) {
    if (!docs.some((d) => d.name === s.name && d.status === "ready")) continue;
    for (const q of s.suggestedQuestions) suggestions.append(h("button", { type: "button", onclick: () => ask(q) }, q));
  }
  const note = config!.demoLiveAi || session?.mode === "real" ? "Answers come only from your documents, with citations. Web results are never mixed in." : "Live chat is off for the public demo. Pick a suggested question to see a precomputed answer.";
  panel.replaceChildren(...kids(
    ready ? log : h("p", { class: "muted" }, "Wait for a breakdown to finish, then ask questions here."),
    suggestions.childElementCount ? h("div", { class: "stack" }, h("h3", {}, "Suggested questions"), suggestions) : null,
    h("p", { class: "small muted" }, note),
    ready ? form : null,
  ));
  async function ask(q: string) {
    if (streaming || !q.trim()) return;
    streaming = true;
    send.disabled = true;
    log.append(msgEl({ role: "user", content: q, citations: [], result_source: "live" }));
    const out = h("div", { class: "msg assistant", "aria-busy": "true" }, "…");
    log.append(out);
    log.scrollTop = log.scrollHeight;
    let text = "";
    let source = "live";
    try {
      const res = await api("POST", "/api/chat", { json: { message: q } });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.*)$/m.exec(block)?.[1];
          const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? "{}");
          if (ev === "meta") source = data.resultSource;
          if (ev === "delta") {
            text += data.t;
            out.textContent = text;
          }
          if (ev === "error") throw new ApiError(502, "chat", data.message);
        }
      }
      out.replaceWith(msgEl({ role: "assistant", content: text, citations: [], result_source: source }));
      input.value = "";
      announce("Answer received.");
    } catch (e) {
      out.replaceWith(h("p", { class: "notice bad", role: "alert" }, e instanceof ApiError ? e.message : "The answer could not be completed."));
    } finally {
      streaming = false;
      send.disabled = false;
      log.scrollTop = log.scrollHeight;
    }
  }
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void ask(input.value.trim());
  });
}

// ------------------------------------------------------------------ web & news
const TOPIC_SUGGESTIONS: Record<string, string[]> = {
  invoice: ["sales tax on design services", "net 30 payment terms late fees"],
  receipt: ["keeping receipts for small business taxes", "sales tax on groceries"],
  "bank statement": ["bank statement reconciliation basics", "interest income reporting threshold"],
  "profit and loss": ["small business profit margin benchmarks restaurants", "cafe expense categories for taxes"],
};

async function renderWeb(panel: HTMLElement, d: Doc) {
  const c = config!;
  try {
    searches = (await apiJson<{ searches: WebSearch[] }>("GET", "/api/search")).searches;
  } catch {
    return;
  }
  const topic = h("input", { type: "text", id: "topic", maxlength: "120", autocomplete: "off" }) as HTMLInputElement;
  const kind = h("select", { id: "kind" }, h("option", { value: "web" }, "Web search"), h("option", { value: "news" }, "Recent news (past week)")) as HTMLSelectElement;
  const btn = h("button", { type: "submit", class: "primary", disabled: !c.searchProvider }, "Review and search") as HTMLButtonElement;
  const sugg = h("div", { class: "suggestions" });
  const key = Object.keys(TOPIC_SUGGESTIONS).find((k) => (d.doc_type ?? "").toLowerCase().includes(k));
  for (const s of key ? TOPIC_SUGGESTIONS[key] : []) sugg.append(h("button", { type: "button", onclick: () => (topic.value = s) }, s));
  const results = h("div", { class: "stack" });
  const renderResults = () => {
    results.replaceChildren();
    for (const s of [...searches].reverse()) {
      results.append(
        h(
          "section",
          { class: "stack", "aria-label": `Results for ${s.topic}` },
          h("h3", {}, `${s.kind === "news" ? "News" : "Web"}: “${s.topic}”`),
          h("p", { class: "small muted" }, `From the web via ${s.provider}${s.created_at || s.retrievedAt ? ` · retrieved ${fmtTime((s.created_at ?? s.retrievedAt)! - skew)}` : ""}. Not from your document; check each source.`),
          s.results.length
            ? h(
                "ul",
                { class: "web-results" },
                ...s.results.map((r) =>
                  h(
                    "li",
                    {},
                    h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer nofollow" }, r.title),
                    h("div", { class: "src" }, r.source, r.date ? ` · ${r.date}` : " · date not provided"),
                    r.snippet ? h("div", { class: "small" }, r.snippet) : null,
                  ),
                ),
              )
            : h("p", {}, "No results."),
        ),
      );
    }
  };
  renderResults();
  const form = h(
    "form",
    { class: "stack" },
    h("div", {}, h("label", { for: "topic" }, "Topic to search"), topic, h("p", { class: "small muted" }, "Describe the topic in general terms. Don't include names, account numbers or amounts from your document — TAXXY blocks those.")),
    h("div", {}, h("label", { for: "kind" }, "Search type"), kind),
    sugg.childElementCount ? h("div", {}, h("p", { class: "small" }, "Ideas:"), sugg) : null,
    h("div", { class: "actions" }, btn),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const t = topic.value.trim().replace(/\s+/g, " ");
    if (t.length < 3) return;
    const ok = await confirmDialog(
      "Send this search?",
      [`This exact text will be sent to ${c.searchProvider?.name}: “${t}”.`, "Nothing from your document is attached.", "Results open third-party websites in a new tab."],
      "Search",
      false,
    );
    if (!ok) return;
    btn.disabled = true;
    form.querySelector(".err")?.remove();
    try {
      const out = await apiJson<({ blocked: true; reasons: string[] } | ({ blocked: false } & WebSearch))>("POST", "/api/search", { json: { topic: t, kind: kind.value, confirmed: true } });
      if (out.blocked) {
        form.append(h("div", { class: "notice warn err", role: "alert" }, h("p", {}, "Not sent. This topic looks like it contains private details:"), h("ul", { class: "tight" }, ...out.reasons.map((r) => h("li", {}, r)))));
      } else {
        searches.push(out);
        renderResults();
        announce(`${out.results.length} web results.`);
      }
    } catch (err) {
      showError(form, err);
    } finally {
      btn.disabled = !c.searchProvider;
    }
  });
  panel.replaceChildren(
    h("p", { class: "notice" }, "Web and news results are kept separate from facts extracted from your document. Searches only run when you confirm the exact topic."),
    c.searchProvider ? form : h("p", { class: "notice warn" }, "Live web search isn't available on this server right now."),
    results,
  );
}

// ------------------------------------------------------------------ export
function renderExport(panel: HTMLElement) {
  const formats: [string, string, string][] = [
    ["xlsx", "Excel (.xlsx)", "Fields, gaps, chat and web results on separate sheets."],
    ["csv", "CSV", "Extracted fields with origin, verification and source."],
    ["md", "Markdown report", "Readable summary including the conversation."],
    ["json", "JSON", "Everything, machine-readable."],
  ];
  panel.replaceChildren(
    h("p", { class: "notice warn" }, "Downloads are saved on your device and stay there after the session ends. TAXXY can't delete them."),
    h(
      "ul",
      { class: "tight" },
      ...formats.map(([f, label, desc]) =>
        h(
          "li",
          {},
          h(
            "button",
            {
              type: "button",
              onclick: async (e: Event) => {
                const b = e.currentTarget as HTMLButtonElement;
                b.disabled = true;
                try {
                  const res = await api("GET", `/api/export?format=${f}`);
                  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `taxxy-report.${f}`;
                  const url = URL.createObjectURL(await res.blob());
                  const a = h("a", { href: url, download: name });
                  document.body.append(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 5000);
                  announce(`${label} downloaded.`);
                } catch (err) {
                  showError(panel, err);
                } finally {
                  b.disabled = false;
                }
              },
            },
            `Download ${label}`,
          ),
          h("span", { class: "small muted" }, ` ${desc}`),
        ),
      ),
    ),
  );
}

// ------------------------------------------------------------------ boot
async function boot() {
  $("end-session").addEventListener("click", () => void endSession());
  $("stay").addEventListener("click", () => void keepalive(true));
  try {
    config = (await (await fetch("/api/config", { cache: "no-store", credentials: "omit" })).json()) as PublicConfig;
  } catch {
    view().replaceChildren(h("p", { class: "notice bad", role: "alert" }, "TAXXY is unavailable right now. Please try again later."));
    return;
  }
  renderLanding();
}
void boot();
