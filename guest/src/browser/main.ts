// TAXXY — GitHub Pages edition (everything runs in this tab).

import { builtinSamples } from "../core/samples.ts";
import { SUPPORTED_SUMMARY } from "../core/files.ts";
import { Workspace, LIMITS, type DocState, type ChatMsg, type WebSearch } from "./engine.ts";
import { toFriendly, type FriendlyError } from "./errors.ts";
import { HttpError } from "../core/types.ts";
import { RELAY_URL } from "./relay-config.ts";

const IDLE_MS = 15 * 60_000;
const MAX_MS = 60 * 60_000;
const WARN_MS = 2 * 60_000;

const samples = builtinSamples();
let ws: Workspace | null = null;
let selected: string | null = null;
let tab: "breakdown" | "ask" | "web" | "export" = "breakdown";
let startedAt = 0;
let lastActive = 0;
let tickTimer: number | undefined;
let streaming = false;
const objectUrls: string[] = [];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const view = () => $("view");

// ------------------------------------------------------------------ DOM helpers (text nodes only)
type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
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
const kids = (...c: Child[]) => c.filter((x): x is Node | string => x !== null && x !== undefined && x !== false);
function announce(msg: string) {
  const live = $("live");
  live.textContent = "";
  setTimeout(() => (live.textContent = msg), 30);
}
const fmtBytes = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(0)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fmtClock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const fmtCountdown = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// ------------------------------------------------------------------ errors: one look everywhere
function errorBox(f: FriendlyError, opts: { retry?: () => void; settings?: boolean } = {}): HTMLElement {
  const box = h(
    "div",
    { class: "notice bad err", role: "alert" },
    h("strong", {}, f.title),
    h("p", {}, f.message),
    f.hint ? h("p", { class: "small" }, f.hint) : null,
  );
  const actions = h("div", { class: "actions" });
  if (opts.retry && f.retryable) actions.append(h("button", { type: "button", onclick: opts.retry }, "Retry"));
  if (opts.settings || ["provider_auth", "needs_groq_key", "needs_key_for_chat", "needs_groq_for_search", "provider_model_unavailable", "live_chat_off"].includes(f.code)) {
    actions.append(h("button", { type: "button", onclick: () => openSettings() }, "Open settings"));
  }
  if (actions.childElementCount) box.append(actions);
  const det = h("details", { class: "small" }, h("summary", {}, "Details"), h("p", {}, `Error code: ${f.code} · Reference: ${f.ref}`));
  if (f.detail) det.append(h("p", {}, `Message from the service: ${f.detail}`));
  box.append(det);
  return box;
}
function showError(where: HTMLElement, e: unknown, provider = "", retry?: () => void) {
  where.querySelectorAll(":scope > .err").forEach((n) => n.remove());
  const f = toFriendly(e, provider);
  where.append(errorBox(f, { retry }));
  announce(`${f.title}. ${f.message}`);
  return f;
}
function globalError(e: unknown) {
  const f = toFriendly(e);
  const bar = $("global-error");
  bar.replaceChildren(errorBox(f), h("button", { type: "button", class: "link", onclick: () => (bar.hidden = true) }, "Dismiss"));
  bar.hidden = false;
}
/** Render a panel; if rendering itself fails, show an error in its place instead of a blank screen. */
async function safeRender(target: HTMLElement, fn: () => void | Promise<void>, retry?: () => void) {
  try {
    await fn();
  } catch (e) {
    target.replaceChildren();
    showError(target, e, "", retry);
  }
}
window.addEventListener("error", (ev) => globalError(ev.error ?? new Error("script error")));
window.addEventListener("unhandledrejection", (ev) => globalError(ev.reason));
const netBanner = () => {
  $("offline").hidden = navigator.onLine;
};
window.addEventListener("online", () => {
  netBanner();
  announce("Back online.");
});
window.addEventListener("offline", () => {
  netBanner();
  announce("You're offline.");
});

// ------------------------------------------------------------------ session lifecycle (memory only)
function start() {
  ws = new Workspace({ fetch: (i, init) => fetch(i, init), samples, now: Date.now });
  ws.relayUrl = RELAY_URL;
  ws.onChange(() => {
    renderSide();
    if (tab === "breakdown") renderDetail();
  });
  startedAt = lastActive = Date.now();
  selected = null;
  tab = "breakdown";
  $("session-bar").hidden = false;
  tickTimer = window.setInterval(tick, 1000);
  tick();
  renderWorkspace();
  announce("Session started. Everything stays in this tab.");
}

function end(reason: "user" | "idle" | "max" | "left") {
  ws?.wipe();
  ws = null;
  window.clearInterval(tickTimer);
  while (objectUrls.length) URL.revokeObjectURL(objectUrls.pop()!);
  closeSource();
  $("session-bar").hidden = true;
  $("expiry-warning").hidden = true;
  renderEnded(reason);
}

function tick() {
  if (!ws) return;
  const now = Date.now();
  const idleLeft = lastActive + IDLE_MS - now;
  const maxLeft = startedAt + MAX_MS - now;
  if (idleLeft <= 0) return end("idle");
  if (maxLeft <= 0) return end("max");
  $("session-timer").textContent = `Ends after ${fmtCountdown(idleLeft)} idle · by ${fmtClock(startedAt + MAX_MS)} at the latest`;
  const warn = $("expiry-warning");
  if (Math.min(idleLeft, maxLeft) <= WARN_MS) {
    warn.hidden = false;
    const maxLimited = maxLeft <= idleLeft;
    $("expiry-text").textContent = maxLimited
      ? `This session reaches its 60-minute limit in ${fmtCountdown(maxLeft)}. Download anything you want to keep.`
      : `Your session will end in ${fmtCountdown(idleLeft)} because of inactivity.`;
    ($("stay") as HTMLButtonElement).hidden = maxLimited;
  } else warn.hidden = true;
}
for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, () => (lastActive = Date.now()), { passive: true });

window.addEventListener("pagehide", () => {
  if (ws) document.body.setAttribute("data-locked", "");
});
window.addEventListener("pageshow", (e) => {
  // Restored from the back/forward cache: the old session must not come back.
  if (e.persisted && ws) end("left");
  document.body.removeAttribute("data-locked");
});
window.addEventListener("beforeunload", (e) => {
  if (ws && ws.docs.length) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// ------------------------------------------------------------------ dialogs
function confirmDialog(title: string, lines: string[], confirmLabel: string, danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = h(
      "dialog",
      { "aria-labelledby": "dlg-title" },
      h("h2", { id: "dlg-title" }, title),
      h("ul", { class: "tight" }, ...lines.map((l) => h("li", {}, l))),
      h("div", { class: "actions" }, h("button", { type: "button", class: danger ? "danger" : "primary", onclick: () => close(true) }, confirmLabel), h("button", { type: "button", onclick: () => close(false) }, "Cancel")),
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

// Keys live in this module only while the dialog is open, then in the Workspace object.
const pendingKeys = { gemini: "", groq: "" };
function openSettings() {
  const groq = h("input", { type: "password", id: "key-groq", autocomplete: "off", spellcheck: "false" }) as HTMLInputElement;
  const gem = h("input", { type: "password", id: "key-gemini", autocomplete: "off", spellcheck: "false" }) as HTMLInputElement;
  groq.value = ws?.keys.groq ?? pendingKeys.groq;
  gem.value = ws?.keys.gemini ?? pendingKeys.gemini;
  const models = ws?.models;
  const mText = h("input", { type: "text", id: "m-text", value: models?.groq.text ?? "openai/gpt-oss-120b" }) as HTMLInputElement;
  const mVision = h("input", { type: "text", id: "m-vision", value: models?.groq.vision ?? "qwen/qwen3.8-27b" }) as HTMLInputElement;
  const mSearch = h("input", { type: "text", id: "m-search", value: models?.groq.search ?? "openai/gpt-oss-120b" }) as HTMLInputElement;
  const mGem = h("input", { type: "text", id: "m-gemini", value: models?.gemini ?? "gemini-3.6-flash" }) as HTMLInputElement;
  const dlg = h(
    "dialog",
    { "aria-labelledby": "set-h", class: "wide" },
    h("h2", { id: "set-h" }, "AI settings"),
    h(
      "p",
      { class: "notice" },
      RELAY_URL
        ? "Keys are optional. Without one, TAXXY uses its free shared connection to Groq. With your own free key, requests go straight from your browser to Groq under your own limits. Keys stay only in this tab's memory and are sent only to their own provider."
        : "Keys are optional, free to create, and stay only in this tab's memory. Each key is sent only to its own provider, directly from your browser. TAXXY has no server.",
    ),
    h(
      "div",
      { class: "stack" },
      h("label", { for: "key-groq" }, "Groq API key — used for your own documents, questions about them, and web search"),
      groq,
      h("p", { class: "small muted" }, "Create one free at console.groq.com/keys. Groq's terms say it doesn't train on API data; you can also turn on zero data retention in its Data Controls."),
      h("label", { for: "key-gemini" }, "Gemini API key — used only for the synthetic samples"),
      gem,
      h("p", { class: "small muted" }, "Create one free at aistudio.google.com/apikey. Google uses free-tier content to improve its products, so TAXXY never sends your own documents to Gemini."),
      h(
        "details",
        {},
        h("summary", {}, "Models (advanced)"),
        h("label", { for: "m-text" }, "Groq text model"),
        mText,
        h("label", { for: "m-vision" }, "Groq vision model (photos, receipts)"),
        mVision,
        h("label", { for: "m-search" }, "Groq web-search model"),
        mSearch,
        h("label", { for: "m-gemini" }, "Gemini model (samples)"),
        mGem,
      ),
    ),
    h(
      "div",
      { class: "actions" },
      h(
        "button",
        {
          type: "button",
          class: "primary",
          onclick: () => {
            const keys = { groq: groq.value.trim(), gemini: gem.value.trim() };
            if (ws) {
              ws.keys = keys;
              ws.models = { gemini: mGem.value.trim() || "gemini-3.6-flash", groq: { text: mText.value.trim(), vision: mVision.value.trim(), search: mSearch.value.trim() } };
            } else Object.assign(pendingKeys, keys);
            dlg.close();
            dlg.remove();
            announce("Settings saved for this tab.");
            if (ws) {
              renderSide();
              renderDetail();
            }
          },
        },
        "Save for this tab",
      ),
      h("button", { type: "button", onclick: () => (dlg.close(), dlg.remove()) }, "Cancel"),
    ),
  );
  dlg.addEventListener("cancel", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  groq.focus();
}

// ------------------------------------------------------------------ views
function renderLanding() {
  const v = view();
  const ack = h("input", { type: "checkbox", id: "ack" }) as HTMLInputElement;
  const btn = h("button", { type: "button", class: "primary", disabled: true }, "Start a session") as HTMLButtonElement;
  ack.addEventListener("change", () => (btn.disabled = !ack.checked));
  btn.addEventListener("click", () => {
    start();
    if (ws) Object.assign(ws.keys, pendingKeys);
    pendingKeys.gemini = pendingKeys.groq = "";
  });
  v.replaceChildren(
    h(
      "section",
      { class: "hero" },
      h("p", { class: "pill" }, "Open source · No sign-up · Runs in your browser"),
      h("h1", {}, "Read a financial document, ask about it, then make it disappear."),
      h(
        "p",
        { class: "lead" },
        RELAY_URL
          ? "TAXXY breaks a document into its figures, shows exactly where each one came from, and answers questions with citations. You can also just ask a question, like the latest news on a company. No sign-up and no API key needed."
          : "TAXXY breaks a document into its figures, shows exactly where each one came from, and answers questions with citations. It has no server: your files never leave this tab except to the AI service you choose.",
      ),
    ),
    h(
      "div",
      { class: "grid2" },
      h(
        "section",
        { class: "card stack", "aria-labelledby": "how-h" },
        h("h2", { id: "how-h" }, "Before you start"),
        h(
          "ul",
          { class: "tight" },
          ...(RELAY_URL
            ? [
                h("li", {}, "No account and no API key needed. Everything you add stays in this tab's memory. Nothing is saved to browser storage or to a TAXXY database."),
                h("li", {}, "The session ends when you click End session, close or reload the tab, leave the page, after 15 minutes of inactivity, or after 60 minutes. You can't reopen it."),
                h(
                  "li",
                  {},
                  "When you analyse a document or ask a question, its text (or the image, for photos) passes through TAXXY's relay to Groq, the AI service, under Groq's terms. The relay holds TAXXY's API key; it doesn't store or log what you send. Your documents are never sent to Gemini.",
                ),
                h("li", {}, "General questions may be searched on the web by Groq. TAXXY blocks questions that contain account numbers, emails or values copied from your documents."),
                h("li", {}, "The shared connection is free and has limits. If it's busy, wait a minute or add your own free Groq key in Settings; then requests go straight from your browser to Groq."),
              ]
            : [
                h("li", {}, "No account. Everything you add stays in this tab's memory. Nothing is saved to browser storage or to any TAXXY server (there isn't one)."),
                h("li", {}, "The session ends when you click End session, close or reload the tab, leave the page, after 15 minutes of inactivity, or after 60 minutes. You can't reopen it."),
                h("li", {}, "Without an API key you can explore four invented sample documents with labelled precomputed results."),
                h("li", {}, "To analyse your own document, add a free Groq key in Settings. Your document's text (or the image, for photos) is then sent from your browser to Groq under your key and Groq's terms. Your documents are never sent to Gemini."),
              ]),
          h("li", {}, "Files you download stay on your device."),
        ),
        h("label", { class: "check" }, ack, h("span", {}, "I understand how this session works and what is sent where.")),
        h("div", { class: "actions" }, btn, h("button", { type: "button", onclick: () => openSettings() }, RELAY_URL ? "Settings (optional keys)" : "Settings (API keys)")),
      ),
      h(
        "section",
        { class: "card stack", "aria-labelledby": "fmt-h" },
        h("h2", { id: "fmt-h" }, "Supported files"),
        h("ul", { class: "tight" }, ...SUPPORTED_SUMMARY.map((f) => h("li", {}, h("strong", {}, `${f.label} (${f.ext})`), ` — ${f.note.replace("by the document provider", "by the AI service")}`))),
        h("p", { class: "small muted" }, `Up to ${fmtBytes(LIMITS.maxFileBytes)} each, ${LIMITS.documents} per session. Scanned PDFs without a text layer can't be read with Groq; upload a photo or screenshot instead.`),
      ),
    ),
  );
  $("main").focus();
}

function renderEnded(reason: "user" | "idle" | "max" | "left") {
  const why = {
    user: "You ended the session.",
    idle: "The session ended after 15 minutes without activity.",
    max: "The session reached its 60-minute limit.",
    left: "The session ended when you left or reloaded the page.",
  }[reason];
  view().replaceChildren(
    h(
      "section",
      { class: "card stack", "aria-labelledby": "ended-h" },
      h("h1", { id: "ended-h" }, "Session ended"),
      h(
        "ul",
        { class: "tight" },
        h("li", {}, why),
        h("li", {}, "Your documents, results, questions, web results and API keys were removed from this tab's memory. TAXXY never stored them anywhere else."),
        h("li", {}, "Text or images already sent to Groq or Google are handled under that provider's own terms and retention, which TAXXY can't delete. See the Privacy page."),
        h("li", {}, "Files you downloaded stay on your device."),
      ),
      h("button", { type: "button", class: "primary", onclick: () => renderLanding() }, "Start a new session"),
    ),
  );
  $("main").focus();
  announce("Session ended.");
}

const STATUS_TEXT: Record<string, string> = { queued: "Waiting…", parsing: "Reading the file…", analyzing: "Analysing…", ready: "Ready", failed: "Failed" };

function renderWorkspace() {
  view().replaceChildren(h("div", { class: "workspace" }, h("aside", { id: "side", class: "card stack", "aria-label": "Documents" }), h("section", { id: "detail", class: "card" })));
  renderSide();
  renderDetail();
  $("main").focus();
}

function keyStatus(): HTMLElement {
  const k = ws!.keys;
  return h(
    "p",
    { class: "small" },
    h("span", { class: `badge ${k.groq || ws!.relayUrl ? "b-doc" : "b-warn"}` }, k.groq ? "Your Groq key" : ws!.relayUrl ? "Shared AI on" : "No Groq key"),
    " ",
    k.gemini ? h("span", { class: "badge b-doc" }, "Gemini key set") : ws!.relayUrl ? null : h("span", { class: "badge b-pre" }, "No Gemini key"),
    " ",
    h("button", { type: "button", class: "link", onclick: () => openSettings() }, "Settings"),
  );
}

function renderSide() {
  const side = document.getElementById("side");
  if (!side || !ws) return;
  void safeRender(side, () => {
    const w = ws!;
    side.replaceChildren(h("h2", {}, "Documents"), keyStatus());
    if (w.docs.length) {
      const list = h("ul", { class: "doclist" });
      for (const d of w.docs) {
        const busy = !["ready", "failed"].includes(d.status);
        list.append(
          h(
            "li",
            { "aria-current": d.id === selected ? "true" : "false" },
            h(
              "button",
              { type: "button", onclick: () => ((selected = d.id), (tab = "breakdown"), renderSide(), renderDetail()) },
              h("strong", {}, d.name),
              h("span", { class: "status" }, d.status === "failed" ? `Failed — ${toFriendly(d.error, w.providerOf(d)).title}` : STATUS_TEXT[d.status]),
              busy ? h("span", { class: "progress", "aria-hidden": "true" }, h("span", {})) : null,
            ),
          ),
        );
      }
      side.append(list);
    }
    const remaining = LIMITS.documents - w.docs.length;
    side.append(
      h(
        "button",
        { type: "button", class: `sample-btn ask-btn${selected === null ? " current" : ""}`, "aria-current": selected === null ? "true" : "false", onclick: () => ((selected = null), renderSide(), renderDetail(), document.getElementById("gq")?.focus()) },
        h("strong", {}, "Ask anything"),
        h("br", {}),
        h("span", { class: "small muted" }, "News, companies, tax basics. No document needed."),
      ),
    );
    side.append(h("h3", {}, "Add your own document"));
    const input = h("input", { type: "file", id: "file", accept: ".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.csv,.txt", class: "sr-only" }) as HTMLInputElement;
    const zone = h(
      "div",
      { class: "dropzone" },
      h("p", {}, "Drop a file here or"),
      h("label", { for: "file", class: "button file-btn" }, "Choose a file"),
      input,
      h("p", { class: "small muted" }, `PDF, PNG, JPEG, WebP, XLSX, CSV, TXT · up to ${fmtBytes(LIMITS.maxFileBytes)} · ${remaining} left`),
      h(
        "p",
        { class: "small" },
        w.keys.groq ? "Analysed by Groq with your key." : w.relayUrl ? "Analysed by Groq through TAXXY's shared connection. No key needed." : "Needs a free Groq key (Settings). Without one the file is checked but not analysed.",
      ),
    );
    const upload = async (file: File) => {
      side.querySelectorAll(":scope > .err").forEach((n) => n.remove());
      if (file.size > LIMITS.maxFileBytes) {
        showError(side, new HttpError(413, "too_large", `That file is larger than ${fmtBytes(LIMITS.maxFileBytes)}.`));
        return;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const d = await w.addFile(file.name, bytes);
        selected = d.id;
        tab = "breakdown";
        renderSide();
        renderDetail();
        announce(`${file.name} added.`);
      } catch (e) {
        showError(side, e);
      }
    };
    input.addEventListener("change", () => input.files?.[0] && void upload(input.files[0]));
    zone.addEventListener("dragover", (e) => (e.preventDefault(), zone.classList.add("over")));
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("over");
      const f = e.dataTransfer?.files?.[0];
      if (f) void upload(f);
    });
    if (remaining > 0) side.append(zone);
    side.append(h("h3", {}, "Or try a synthetic sample"));
    for (const s of samples.list()) {
      const used = w.docs.some((d) => d.sampleId === s.id);
      side.append(
        h(
          "button",
          {
            type: "button",
            class: "sample-btn",
            disabled: used || remaining <= 0,
            onclick: async () => {
              try {
                const d = await w.addSample(s.id);
                selected = d.id;
                tab = "breakdown";
                renderSide();
                renderDetail();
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
  });
}

function renderDetail() {
  const el = document.getElementById("detail");
  if (!el || !ws) return;
  const d = ws.docs.find((x) => x.id === selected);
  if (!d) {
    void safeRender(el, () => renderGeneral(el), () => renderDetail());
    return;
  }
  const tabs: [typeof tab, string][] = [
    ["breakdown", "Breakdown"],
    ["ask", "Ask"],
    ["web", "Web & news"],
    ["export", "Export"],
  ];
  const tabBar = h("div", { class: "tabs", role: "tablist", "aria-label": "Document views" });
  for (const [id, label] of tabs) {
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
            document.getElementById(`tab-${id}`)?.focus();
          },
          onkeydown: (e: KeyboardEvent) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
            const i = tabs.findIndex(([t]) => t === tab);
            tab = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length][0];
            renderDetail();
            document.getElementById(`tab-${tab}`)?.focus();
          },
        },
        label,
      ),
    );
  }
  const panel = h("div", { id: "panel", role: "tabpanel", "aria-labelledby": `tab-${tab}` });
  el.replaceChildren(h("h2", { class: "flush" }, d.name), tabBar, panel);
  const again = () => renderDetail();
  if (tab === "breakdown") void safeRender(panel, () => renderBreakdown(panel, d), again);
  if (tab === "ask") void safeRender(panel, () => renderAsk(panel), again);
  if (tab === "web") void safeRender(panel, () => renderWeb(panel, d), again);
  if (tab === "export") void safeRender(panel, () => renderExport(panel), again);
}

const ORIGIN_BADGE: Record<string, [string, string]> = { document: ["From document", "b-doc"], calculated: ["Calculated", "b-calc"], interpretation: ["Interpretation", "b-interp"] };
const WARN_V = new Set(["quote_not_found", "value_not_in_quote", "no_source", "recompute_mismatch", "not_recomputable"]);
const PROVIDER_NAME: Record<string, string> = { groq: "Groq", relay: "Groq", gemini: "Google Gemini" };

function renderBreakdown(panel: HTMLElement, d: DocState) {
  const w = ws!;
  if (d.status === "failed") {
    showError(panel, d.error, w.providerOf(d), () => w.retry(d.id));
    return;
  }
  if (d.status !== "ready") {
    panel.replaceChildren(h("p", { "aria-busy": "true" }, STATUS_TEXT[d.status] ?? "Working…"), h("div", { class: "progress" }, h("span", {})));
    return;
  }
  panel.append(
    ...kids(
      h("p", {}, h("strong", {}, d.docType ?? "Document"), d.pageCount ? ` · ${d.pageCount} page(s)` : "", d.sheetCount ? ` · ${d.sheetCount} sheet(s)` : ""),
      d.resultSource === "precomputed"
        ? h("p", { class: "notice warn" }, h("span", { class: "badge b-pre" }, "Precomputed"), " Stored result for a synthetic sample (no API key set). TAXXY still re-checked every quote and calculation against the file.")
        : h(
            "p",
            { class: "notice" },
            `Live analysis by ${PROVIDER_NAME[d.provider ?? ""] ?? d.provider} (${d.model}) ${d.provider === "groq" && !w.keys.groq ? "through TAXXY's shared connection" : "using your key"}. TAXXY re-checked each quote and calculation.`,
          ),
      d.summary ? h("p", {}, d.summary) : null,
      d.textSource === "model_transcription" ? h("p", { class: "notice warn small" }, "This file had no text layer, so its text comes from the AI's transcription. Matches against it are not independent checks.") : null,
    ),
  );
  if (d.kind === "image") {
    const url = URL.createObjectURL(new Blob([d.bytes as Uint8Array<ArrayBuffer>], { type: d.mime }));
    objectUrls.push(url);
    panel.append(h("details", {}, h("summary", {}, "Show the image"), h("img", { src: url, alt: `Image ${d.name}`, class: "preview-img" })));
  }
  if (!d.fields.length) panel.append(h("p", { class: "notice warn" }, "No values were extracted from this document."));
  const table = h("table", { class: "fields" }, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Item"), h("th", { scope: "col" }, "Value"), h("th", { scope: "col" }, "Where it came from"), h("th", { scope: "col" }, "Check"))));
  const tbody = h("tbody", {});
  for (const f of d.fields) {
    const [ol, oc] = ORIGIN_BADGE[f.origin] ?? [f.origin, "b-interp"];
    const vc = WARN_V.has(f.verification) ? "b-bad" : f.verification === "found_in_transcription" ? "b-warn" : f.verification === "interpretation" ? "b-interp" : "b-doc";
    tbody.append(
      h(
        "tr",
        {},
        h("td", {}, f.label, f.note ? h("div", { class: "small muted" }, f.note) : null),
        h("td", { class: "value" }, f.value),
        h(
          "td",
          {},
          h("span", { class: `badge ${oc}` }, ol),
          " ",
          f.source_ref && w.source(f.source_ref)
            ? h("button", { type: "button", class: "cite", "aria-label": `Open source ${f.source_ref}`, onclick: (e: Event) => openSource(f.source_ref!, f.quote ?? f.value, e.currentTarget as HTMLElement) }, f.source_ref)
            : null,
          f.formula ? h("div", { class: "small muted" }, `${f.formula.op}(${f.formula.inputs.join(", ")})`) : null,
        ),
        h("td", {}, h("span", { class: `badge ${vc}` }, f.verification_label)),
      ),
    );
  }
  table.append(tbody);
  if (d.fields.length) panel.append(table);
  if (d.gaps.length) panel.append(h("h3", {}, "Not in the document"), h("ul", { class: "tight" }, ...d.gaps.map((g) => h("li", {}, h("strong", {}, g.item), ` — ${g.reason}`))));
}

// ------------------------------------------------------------------ source viewer
let lastFocus: HTMLElement | null = null;
function closeSource() {
  document.getElementById("source-panel")?.remove();
  lastFocus?.focus();
  lastFocus = null;
}
function openSource(ref: string, highlight: string, opener: HTMLElement) {
  closeSource();
  const src = ws?.source(ref);
  if (!src) {
    globalError(new HttpError(404, "missing_source", "That source is no longer available in this session."));
    return;
  }
  lastFocus = opener;
  const pre = h("pre", { tabindex: "0" });
  const text = src.text;
  const map: number[] = [];
  let flat = "";
  for (let i = 0; i < text.length; i++) {
    const ch = /\s/.test(text[i]) ? " " : text[i].toLowerCase();
    if (ch === " " && flat.endsWith(" ")) continue;
    flat += ch;
    map.push(i);
  }
  const needle = highlight.toLowerCase().replace(/\s+/g, " ").trim();
  const at = needle ? flat.indexOf(needle) : -1;
  if (at >= 0) {
    const s = map[at];
    const e = map[at + needle.length - 1] + 1;
    pre.append(text.slice(0, s), h("mark", {}, text.slice(s, e)), text.slice(e));
  } else pre.append(text);
  const close = h("button", { type: "button", onclick: closeSource }, "Close");
  const panel = h(
    "div",
    { id: "source-panel", class: "source-panel", role: "dialog", "aria-modal": "true", "aria-labelledby": "src-h" },
    h(
      "header",
      {},
      h("div", {}, h("strong", { id: "src-h" }, `${src.ref} · ${src.label}`), h("div", { class: "small muted" }, src.document_name), h("span", { class: `badge ${src.origin === "parsed" ? "b-doc" : "b-warn"}` }, src.origin === "parsed" ? "Text read by TAXXY from the file" : "AI transcription (OCR) — not independently checked")),
      close,
    ),
    pre,
  );
  panel.addEventListener("keydown", (e) => e.key === "Escape" && closeSource());
  document.body.append(panel);
  close.focus();
  pre.querySelector("mark")?.scrollIntoView({ block: "center" });
}

// ------------------------------------------------------------------ ask
function md(text: string): HTMLElement {
  const wrap = h("div", {});
  const inline = (s: string, into: HTMLElement) => {
    const re = /\*\*([^*]+)\*\*|\[([A-Z]\d{1,4})\]/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      into.append(s.slice(last, m.index));
      if (m[1]) into.append(h("strong", {}, m[1]));
      else if (ws?.source(m[2])) {
        const ref = m[2];
        into.append(h("button", { type: "button", class: "cite", "aria-label": `Open source ${ref}`, onclick: (e: Event) => openSource(ref, "", e.currentTarget as HTMLElement) }, ref));
      } else into.append(m[0]);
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
  if (m.role === "user") return h("div", { class: "msg user" }, m.content);
  return h("div", { class: "msg assistant" }, md(m.content), h("div", { class: "meta" }, m.result_source === "precomputed" ? "Precomputed answer (synthetic demo)" : `Live answer by ${PROVIDER_NAME[m.provider ?? ""] ?? "AI"} · cites your documents only`));
}

function renderAsk(panel: HTMLElement) {
  const w = ws!;
  const ready = w.docs.some((d) => d.status === "ready");
  const log = h("div", { class: "chat-log", role: "log", "aria-live": "polite", "aria-label": "Conversation" }, ...w.chat.map(msgEl));
  const input = h("textarea", { id: "q", maxlength: "2000", rows: "2", placeholder: "Ask about your documents…" }) as HTMLTextAreaElement;
  const send = h("button", { type: "submit", class: "primary" }, "Ask") as HTMLButtonElement;
  const form = h("form", { class: "stack" }, h("label", { for: "q" }, "Your question"), input, h("div", { class: "actions" }, send));
  const sugg = h("div", { class: "suggestions" }, ...w.suggestedFor().map((q) => h("button", { type: "button", onclick: () => void ask(q) }, q)));
  const pid = w.chatProviderId();
  const note = pid
    ? `Answers come only from your documents, with citations, via ${PROVIDER_NAME[pid] ?? pid}.${w.hasUploads() ? " Because your own document is loaded, questions go to Groq only." : ""}`
    : "No AI connection: pick a suggested question to see a precomputed answer, or add a key in Settings.";
  panel.replaceChildren(...kids(ready ? log : h("p", { class: "muted" }, "Wait for a breakdown to finish, then ask questions here."), sugg.childElementCount ? h("div", { class: "stack" }, h("h3", {}, "Suggested questions"), sugg) : null, h("p", { class: "small muted" }, note), ready ? form : null));
  async function ask(q: string) {
    if (streaming || !q.trim()) return;
    panel.querySelectorAll(":scope > .err").forEach((n) => n.remove());
    streaming = true;
    send.disabled = true;
    log.append(msgEl({ role: "user", content: q, citations: [], result_source: "live" }));
    const out = h("div", { class: "msg assistant", "aria-busy": "true" }, "…");
    log.append(out);
    let text = "";
    try {
      const m = await w.ask(q, (t) => {
        text += t;
        out.textContent = text;
      });
      out.replaceWith(msgEl(m));
      input.value = "";
      announce("Answer received.");
    } catch (e) {
      out.remove();
      log.lastElementChild?.remove();
      showError(panel, e, w.chatProviderId(), () => void ask(q));
    } finally {
      streaming = false;
      send.disabled = false;
      log.scrollTop = log.scrollHeight;
    }
  }
  form.addEventListener("submit", (e) => (e.preventDefault(), void ask(input.value.trim())));
}

// ------------------------------------------------------------------ web & news
function searchEl(s: WebSearch): HTMLElement {
  const ask = s.kind === "ask";
  return h(
    "section",
    { class: `stack search-result${ask ? " answer" : ""}`, "aria-label": `${ask ? "Answer to" : "Results for"} ${s.topic}` },
    h("h3", {}, ask ? s.topic : `${s.kind === "news" ? "News" : "Web"}: “${s.topic}”`),
    s.summary ? (ask ? md(s.summary) : h("p", { class: "small" }, s.summary)) : h("p", { class: "muted" }, "No answer text came back."),
    s.results.length
      ? h(
          "details",
          { open: !ask },
          h("summary", {}, `${s.results.length} source${s.results.length === 1 ? "" : "s"}`),
          h("ul", { class: "web-results" }, ...s.results.map((r) => h("li", {}, h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer nofollow" }, r.title), h("div", { class: "src" }, r.source, r.date ? ` · ${r.date}` : " · date not provided"), r.snippet ? h("div", { class: "small" }, r.snippet) : null))),
        )
      : h("p", { class: "notice warn small" }, "No linkable sources came back, so check this answer elsewhere before relying on it."),
    h("p", { class: "small muted" }, `From the web via ${s.provider} · ${fmtClock(s.retrievedAt)}. ${ask ? "AI-written; check the sources. Not tax, legal or financial advice." : "Not from your document; check each source."}`),
  );
}

// "Ask anything": general questions and news, no document needed.
function renderGeneral(el: HTMLElement) {
  const w = ws!;
  const q = h("textarea", { id: "gq", maxlength: "300", rows: "2", placeholder: "e.g. What's the latest news on Google?" }) as HTMLTextAreaElement;
  const send = h("button", { type: "submit", class: "primary" }, "Ask") as HTMLButtonElement;
  const answers = h("div", { class: "stack", role: "log", "aria-live": "polite", "aria-label": "Answers" });
  const draw = () => answers.replaceChildren(...[...w.searches].filter((s) => s.kind === "ask").reverse().map(searchEl));
  const ideas = ["What's the latest news on Google?", "What changed in US federal tax brackets this year?", "How do quarterly estimated taxes work?", "What is a 1099-NEC?"];
  const form = h(
    "form",
    { class: "stack" },
    h("label", { for: "gq" }, "Your question"),
    q,
    h("div", { class: "suggestions" }, ...ideas.map((t) => h("button", { type: "button", onclick: () => ((q.value = t), void submit()) }, t))),
    h("div", { class: "actions" }, send),
    h(
      "p",
      { class: "small muted" },
      w.groqVia()
        ? `Sent to Groq${w.groqVia() === "relay" ? " through TAXXY's shared connection" : " with your key"}, which may search the web. Don't include account numbers or personal details.`
        : "Needs an AI connection: add a free Groq key in Settings.",
    ),
  );
  q.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  });
  form.addEventListener("submit", (e) => (e.preventDefault(), void submit()));
  let busy = false;
  async function submit() {
    const text = q.value.trim().replace(/\s+/g, " ");
    if (busy || !text) return;
    form.querySelectorAll(".err").forEach((n) => n.remove());
    busy = true;
    send.disabled = true;
    const pending = h("p", { class: "muted", "aria-busy": "true" }, "Looking that up…", h("span", { class: "progress", "aria-hidden": "true" }, h("span", {})));
    answers.prepend(pending);
    try {
      const out = await w.search(text, "ask");
      pending.remove();
      if (out.blocked) {
        form.append(h("div", { class: "notice warn err", role: "alert" }, h("strong", {}, "Not sent"), h("p", {}, "This question looks like it contains private details:"), h("ul", { class: "tight" }, ...out.reasons.map((r) => h("li", {}, r)))));
      } else {
        q.value = "";
        draw();
        announce("Answer ready.");
      }
    } catch (err) {
      pending.remove();
      showError(form, err, w.groqLabel(), () => void submit());
    } finally {
      busy = false;
      send.disabled = false;
    }
  }
  draw();
  el.replaceChildren(
    h("h2", { class: "flush" }, "Ask anything"),
    h("p", { class: "muted" }, "Ask about news, companies, markets or tax basics. To work with a document, upload it or pick a sample on the left."),
    form,
    answers,
  );
}

function renderWeb(panel: HTMLElement, d: DocState) {
  const w = ws!;
  const topic = h("input", { type: "text", id: "topic", maxlength: "120", autocomplete: "off" }) as HTMLInputElement;
  const kind = h("select", { id: "kind" }, h("option", { value: "web" }, "Web search"), h("option", { value: "news" }, "Recent news")) as HTMLSelectElement;
  const btn = h("button", { type: "submit", class: "primary" }, "Review and search") as HTMLButtonElement;
  const ideas: Record<string, string[]> = {
    invoice: ["sales tax on design services", "net 30 payment terms late fees"],
    receipt: ["keeping receipts for small business taxes"],
    bank: ["bank statement reconciliation basics"],
    profit: ["restaurant profit margin benchmarks"],
  };
  const key = Object.keys(ideas).find((k) => (d.docType ?? "").toLowerCase().includes(k));
  const results = h("div", { class: "stack" });
  const draw = () => results.replaceChildren(...[...w.searches].filter((s) => s.kind !== "ask").reverse().map(searchEl));
  draw();
  const form = h(
    "form",
    { class: "stack" },
    h("div", {}, h("label", { for: "topic" }, "Topic to search"), topic, h("p", { class: "small muted" }, "Use general terms. TAXXY blocks topics that contain names, numbers or amounts from your documents.")),
    h("div", {}, h("label", { for: "kind" }, "Search type"), kind),
    key ? h("div", { class: "suggestions" }, ...ideas[key].map((s) => h("button", { type: "button", onclick: () => (topic.value = s) }, s))) : null,
    h("div", { class: "actions" }, btn),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    form.querySelectorAll(".err").forEach((n) => n.remove());
    const t = topic.value.trim().replace(/\s+/g, " ");
    if (t.length < 3) {
      showError(form, new HttpError(400, "bad_topic", "Use a topic between 3 and 120 characters."));
      return;
    }
    if (!(await confirmDialog("Send this search?", [`This exact text will be sent to Groq web search: “${t}”.`, "Nothing from your documents is attached.", "Results link to third-party websites."], "Search", false))) return;
    btn.disabled = true;
    try {
      const out = await w.search(t, kind.value === "news" ? "news" : "web");
      if (out.blocked) form.append(h("div", { class: "notice warn err", role: "alert" }, h("strong", {}, "Not sent"), h("p", {}, "This topic looks like it contains private details:"), h("ul", { class: "tight" }, ...out.reasons.map((r) => h("li", {}, r)))));
      else {
        draw();
        announce(`${out.results.length} web results.`);
      }
    } catch (err) {
      showError(form, err, w.groqLabel());
    } finally {
      btn.disabled = false;
    }
  });
  panel.replaceChildren(h("p", { class: "notice" }, "Web and news results stay separate from facts extracted from your documents. Searches only run after you confirm the exact topic."), form, results);
}

// ------------------------------------------------------------------ export
function renderExport(panel: HTMLElement) {
  const formats: [string, string][] = [
    ["xlsx", "Excel (.xlsx)"],
    ["csv", "CSV"],
    ["md", "Markdown report"],
    ["json", "JSON"],
  ];
  panel.replaceChildren(
    h("p", { class: "notice warn" }, "Downloads are saved on your device and stay there after the session ends."),
    h(
      "ul",
      { class: "tight" },
      ...formats.map(([f, label]) =>
        h(
          "li",
          {},
          h(
            "button",
            {
              type: "button",
              onclick: () => {
                panel.querySelectorAll(":scope > .err").forEach((n) => n.remove());
                try {
                  const out = ws!.exportReport(f);
                  const url = URL.createObjectURL(new Blob([out.body as BlobPart], { type: out.type }));
                  const a = h("a", { href: url, download: out.name });
                  document.body.append(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 5000);
                  announce(`${label} downloaded.`);
                } catch (e) {
                  showError(panel, e);
                }
              },
            },
            `Download ${label}`,
          ),
        ),
      ),
    ),
  );
}

// ------------------------------------------------------------------ boot
function boot() {
  if (window.top !== window.self) {
    // GitHub Pages can't send frame-ancestors; refuse to run inside another site's frame.
    document.body.replaceChildren(h("p", { class: "notice bad" }, "TAXXY can't run inside another website. Open it directly."));
    return;
  }
  $("end-session").addEventListener("click", async () => {
    if (await confirmDialog("End session and delete data?", ["Your documents, results, questions, web results and API keys will be removed from this tab.", "Files you downloaded stay on your device."], "End session and delete data")) end("user");
  });
  $("stay").addEventListener("click", () => ((lastActive = Date.now()), tick()));
  $("open-settings").addEventListener("click", () => openSettings());
  netBanner();
  renderLanding();
}
try {
  boot();
} catch (e) {
  globalError(e);
}
