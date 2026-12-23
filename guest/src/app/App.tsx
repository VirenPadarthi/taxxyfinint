import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { CircleAlert, Clock, Download, FileText, Globe, Lock, RotateCw, ScanText, Send, Sparkles, Upload, X } from "lucide-react";
import { Atmosphere } from "@/components/Atmosphere";
import { Button, Card } from "@/components/kit";
import { cn } from "@/lib/utils";
import * as lib from "./lib.ts";
import type * as Engine from "./lib.ts";

/*
 * TAXXY workspace for the static GitHub Pages site. No account, no API key, no server:
 * files are read in the browser (text layer + OCR), and only the topic of an "Ask anything"
 * question goes out (to the GDELT news index and Wikipedia). Nothing is written to storage,
 * cookies or localStorage; ending the session or closing the tab erases everything.
 */

const IDLE_MS = 15 * 60_000;
const MAX_MS = 60 * 60_000;
const WARN_MS = 2 * 60_000;

type Lib = typeof lib;
type View = { kind: "ask" } | { kind: "doc"; id: string };

/** Plain link (the site has no client-side router). */
function Link({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  return (
    <a href={to} className={className}>
      {children}
    </a>
  );
}

export function TryPage() {
  const [ws, setWs] = useState<Engine.Workspace | null>(null);
  const [ended, setEnded] = useState<null | "user" | "idle" | "max">(null);

  const end = useCallback(
    (why: "user" | "idle" | "max") => {
      ws?.wipe();
      void lib.stopReader();
      setWs(null);
      setEnded(why);
      window.scrollTo({ top: 0 });
    },
    [ws],
  );

  return (
    <div className="relative min-h-screen">
      <Atmosphere />
      <TopBar ws={ws} onEnd={end} />
      <main id="main" className="mx-auto w-full max-w-7xl px-4 pb-16 sm:px-6">
        {ws ? (
          <WorkspaceView lib={lib} ws={ws} />
        ) : (
          <Intro
            ready
            ended={ended}
            onStart={() => {
              setEnded(null);
              setWs(lib.createWorkspace());
            }}
          />
        )}
      </main>
    </div>
  );
}

/* ------------------------------------------------------------------ top bar + session */

function TopBar({ ws, onEnd }: { ws: Engine.Workspace | null; onEnd: (why: "user" | "idle" | "max") => void }) {
  const [left, setLeft] = useState(IDLE_MS);

  useEffect(() => {
    if (!ws) return;
    const startedAt = Date.now();
    let lastActive = startedAt;
    setLeft(IDLE_MS);
    const touch = () => {
      lastActive = Date.now();
    };
    const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, touch, { passive: true });
    const tick = window.setInterval(() => {
      const t = Date.now();
      setLeft(Math.max(0, Math.min(IDLE_MS - (t - lastActive), MAX_MS - (t - startedAt))));
      if (t - startedAt >= MAX_MS) onEnd("max");
      else if (t - lastActive >= IDLE_MS) onEnd("idle");
    }, 1000);
    // Leaving or reloading the page ends the session; warn first if there's work to lose.
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (ws.docs.length || ws.searches.length || ws.chat.length) e.preventDefault();
    };
    const pageHide = () => ws.wipe();
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pagehide", pageHide);
    return () => {
      for (const e of events) window.removeEventListener(e, touch);
      window.clearInterval(tick);
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("pagehide", pageHide);
    };
  }, [ws, onEnd]);

  return (
    <header className="sticky top-0 z-30 border-b border-border/60 bg-background/70 backdrop-blur-xl">
      <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-3 px-4 py-4 sm:px-6">
        <Link to="./" className="text-sm font-semibold tracking-[0.28em]">
          TAXXY
        </Link>
        {ws ? (
          <>
            <span className="ml-auto inline-flex items-center gap-2 rounded-full border border-border/70 bg-card/60 px-3 py-1.5 text-[0.75rem] text-muted-foreground">
              <Lock className="h-3.5 w-3.5" strokeWidth={1.7} />
              <span className="hidden sm:inline">Private session ·</span>
              <span className="tabular-nums" aria-live="off">
                {left <= WARN_MS ? `Ends in ${fmtLeft(left)}` : `${fmtLeft(left)} left`}
              </span>
            </span>
            <Button size="sm" variant="quiet" onClick={() => onEnd("user")}>
              <X className="h-3.5 w-3.5" strokeWidth={1.8} />
              End session
            </Button>
          </>
        ) : (
          <Link to="privacy.html" className="ml-auto text-[0.8125rem] text-muted-foreground hover:text-foreground">
            How your data is handled
          </Link>
        )}
      </div>
      {ws && left <= WARN_MS ? (
        <div role="status" className="border-t border-border/60 bg-card/80 px-6 py-2 text-center text-[0.8125rem]">
          Your session ends in {fmtLeft(left)} and everything in it will be deleted. Move or click to stay.
        </div>
      ) : null}
    </header>
  );
}

function fmtLeft(ms: number) {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/* ------------------------------------------------------------------ intro */

function Intro({ ready, ended, onStart }: { ready: boolean; ended: null | "user" | "idle" | "max"; onStart: () => void }) {
  const [agreed, setAgreed] = useState(false);
  return (
    <section className="mx-auto flex min-h-[calc(100vh-120px)] max-w-3xl flex-col justify-center py-12">
      {ended ? (
        <div className="rise mb-8">
          <Notice tone="ok" title="Session ended. Everything was deleted.">
            {ended === "idle"
              ? "It ended after 15 minutes without activity."
              : ended === "max"
                ? "Sessions last at most 60 minutes."
                : "Your documents, answers and questions are gone from this tab."}
          </Notice>
        </div>
      ) : null}
      <p className="rise mb-6 text-[0.6875rem] font-medium uppercase tracking-[0.22em] text-muted-foreground">
        Try it now · No account
      </p>
      <h1 className="rise text-4xl font-semibold leading-[1.06] tracking-[-0.03em] sm:text-5xl" style={{ animationDelay: "80ms" }}>
        <span className="metal-text">Read a financial document.</span>
        <br />
        <span className="text-muted-foreground">Then make it disappear.</span>
      </h1>
      <p className="rise mt-6 max-w-2xl text-lg leading-relaxed text-muted-foreground" style={{ animationDelay: "160ms" }}>
        Upload an invoice, statement, workbook, scan or receipt photo and TAXXY reads it in your browser, pulls out the figures
        and shows exactly where each one came from. Or ask about the latest news on a company. No sign-up, no API key.
      </p>

      <Card className="rise mt-10 p-6 sm:p-8" style={{ animationDelay: "240ms" }}>
        <ul className="grid gap-4 text-[0.875rem] leading-relaxed text-muted-foreground sm:grid-cols-2">
          <Point title="Your files never leave this device">
            PDFs, scans, photos and spreadsheets are read inside this browser tab, including text recognition (OCR). No upload
            to a server, no account, no cookies.
          </Point>
          <Point title="Deleted when you're done">
            End the session, close or reload the tab, stay idle 15 minutes, or reach 60 minutes, and it's all gone.
          </Point>
          <Point title="News questions go to public sources">
            For “Ask anything”, only the topic of your question is sent to public news and reference sources (GDELT, Hacker
            News search, Wikipedia). Never your documents.
          </Point>
          <Point title="Read, not guessed">
            Every figure is copied from the file with a link to its page, sheet or row. Unclear OCR readings are marked.
          </Point>
        </ul>
        <label className="mt-7 flex cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-[var(--foreground)]"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
          />
          <span>
            I'm 18 or older, I agree to the{" "}
            <Link to="terms.html" className="underline underline-offset-2">
              Terms
            </Link>
            , and I understand what stays on my device and what is sent where (
            <Link to="privacy.html" className="underline underline-offset-2">
              Privacy
            </Link>
            ).
          </span>
        </label>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Button size="lg" disabled={!agreed || !ready} onClick={onStart}>
            {ready ? "Start a private session" : "Loading…"}
          </Button>
        </div>
      </Card>
      <p className="mt-6 text-xs text-muted-foreground">
        Informational tool — not tax, legal, accounting or financial advice. Check important figures against the original document.
      </p>
      <Footer />
    </section>
  );
}

function Footer() {
  return (
    <nav aria-label="Legal" className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-[0.8125rem] text-muted-foreground">
      <a href="privacy.html" className="hover:text-foreground">Privacy</a>
      <a href="terms.html" className="hover:text-foreground">Terms</a>
      <a href="security.html" className="hover:text-foreground">Security</a>
      <a href="https://github.com/VirenPadarthi/taxxyfinint" className="hover:text-foreground">Source code</a>
    </nav>
  );
}

function Point({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li>
      <p className="font-medium tracking-tight text-foreground">{title}</p>
      <p className="mt-1">{children}</p>
    </li>
  );
}

/* ------------------------------------------------------------------ workspace */

function useEngine(ws: Engine.Workspace) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const off = ws.onChange(bump);
    return () => {
      off();
    };
  }, [ws]);
}

function WorkspaceView({ lib, ws }: { lib: Lib; ws: Engine.Workspace }) {
  useEngine(ws);
  const [view, setView] = useState<View>({ kind: "ask" });
  const [source, setSource] = useState<string | null>(null);
  const doc = view.kind === "doc" ? (ws.docs.find((d) => d.id === view.id) ?? null) : null;

  return (
    <div className="grid gap-5 pt-6 lg:grid-cols-[300px_minmax(0,1fr)]">
      <div className="order-2 lg:order-1">
        <Sidebar lib={lib} ws={ws} view={view} setView={setView} />
      </div>
      <div className="order-1 min-w-0 lg:order-2">
        {doc ? (
          <DocumentView key={doc.id} lib={lib} ws={ws} doc={doc} openSource={setSource} />
        ) : (
          <AskAnything lib={lib} ws={ws} />
        )}
      </div>
      {source ? <SourcePanel ws={ws} refId={source} onClose={() => setSource(null)} /> : null}
    </div>
  );
}

function Sidebar({ lib, ws, view, setView }: { lib: Lib; ws: Engine.Workspace; view: View; setView: (v: View) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const remaining = lib.LIMITS.documents - ws.docs.length;

  // On phones the main panel sits above this list, so bring it into view after a choice.
  function show(v: View) {
    setView(v);
    if (window.matchMedia("(max-width: 1023px)").matches) window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function add(file: File) {
    setError(null);
    try {
      const doc = await ws.addFile(file.name, new Uint8Array(await file.arrayBuffer()));
      show({ kind: "doc", id: doc.id });
    } catch (e) {
      setError(e);
    }
  }
  async function addSample(id: string) {
    setError(null);
    try {
      const doc = await ws.addSample(id);
      show({ kind: "doc", id: doc.id });
    } catch (e) {
      setError(e);
    }
  }
  async function addExample(file: string) {
    setError(null);
    try {
      const doc = await lib.loadExample(ws, file);
      show({ kind: "doc", id: doc.id });
    } catch (e) {
      setError(e);
    }
  }

  return (
    <Card className="h-fit space-y-6 p-4 lg:sticky lg:top-24">
      <button
        type="button"
        onClick={() => show({ kind: "ask" })}
        aria-current={view.kind === "ask"}
        className={cn(
          "metal-edge flex w-full items-start gap-3 rounded-2xl px-3.5 py-3 text-left transition-colors duration-300",
          view.kind === "ask" ? "bg-accent" : "hover:bg-accent/60",
        )}
      >
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.6} />
        <span>
          <span className="block text-sm font-medium tracking-tight">Ask anything</span>
          <span className="block text-xs text-muted-foreground">News, companies, tax basics</span>
        </span>
      </button>

      {ws.docs.length ? (
        <div>
          <Label>Your documents</Label>
          <ul className="mt-2 space-y-1">
            {ws.docs.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={() => show({ kind: "doc", id: d.id })}
                  aria-current={view.kind === "doc" && view.id === d.id}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left transition-colors duration-300",
                    view.kind === "doc" && view.id === d.id ? "bg-accent" : "hover:bg-accent/60",
                  )}
                >
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.6} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{d.name}</span>
                    <StatusLine doc={d} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div>
        <Label>Add a document</Label>
        {remaining > 0 ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              const f = e.dataTransfer.files[0];
              if (f) void add(f);
            }}
            className={cn(
              "mt-2 flex flex-col items-center gap-3 rounded-2xl border border-dashed px-4 py-6 text-center transition-colors",
              drag ? "border-foreground/40 bg-accent/60" : "border-border/80",
            )}
          >
            <Upload className="h-5 w-5 text-muted-foreground" strokeWidth={1.5} />
            <Button size="sm" variant="quiet" onClick={() => input.current?.click()}>
              Choose a file
            </Button>
            <p className="text-[0.6875rem] leading-relaxed text-muted-foreground">
              PDF (text or scanned), photo, Excel, CSV or text · up to {Math.round(lib.LIMITS.maxFileBytes / 1048576)} MB · {remaining} left
            </p>
            <input
              ref={input}
              type="file"
              className="sr-only"
              aria-label="Choose a document"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.csv,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void add(f);
              }}
            />
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">You've reached the 5-document limit for one session.</p>
        )}
        {error ? (
          <div className="mt-3">
            <ErrorCard lib={lib} error={error} provider="" onDismiss={() => setError(null)} compact />
          </div>
        ) : null}
      </div>

      <div>
        <Label>Or try an example file</Label>
        <ul className="mt-2 space-y-1.5">
          {lib.EXAMPLE_FILES.map((x) => {
            const used = ws.docs.some((d) => d.name === x.file);
            return (
              <li key={x.file}>
                <button
                  type="button"
                  disabled={used || remaining <= 0}
                  onClick={() => void addExample(x.file)}
                  className="w-full rounded-2xl px-3.5 py-2.5 text-left transition-colors duration-300 hover:bg-accent/60 disabled:opacity-45"
                >
                  <span className="block text-[0.8125rem] font-medium">{x.title}</span>
                  <span className="block text-[0.6875rem] leading-relaxed text-muted-foreground">
                    {x.file} · {x.note}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 px-1 text-[0.6875rem] leading-relaxed text-muted-foreground">
          Invented documents, read in your browser exactly like an upload.
        </p>
      </div>

      <div>
        <Label>Example results</Label>
        <ul className="mt-2 space-y-1.5">
          {lib.sampleList().map((s) => {
            const used = ws.docs.some((d) => d.sampleId === s.id);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  disabled={used || remaining <= 0}
                  onClick={() => void addSample(s.id)}
                  className="w-full rounded-2xl px-3.5 py-2.5 text-left transition-colors duration-300 hover:bg-accent/60 disabled:opacity-45"
                >
                  <span className="block break-words text-[0.8125rem] font-medium">{s.name}</span>
                  <span className="block text-[0.6875rem] leading-relaxed text-muted-foreground">{s.description}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 px-1 text-[0.6875rem] leading-relaxed text-muted-foreground">
          Invented documents with a stored, labelled example of a full AI breakdown.
        </p>
      </div>
    </Card>
  );
}

function StatusLine({ doc }: { doc: Engine.DocState }) {
  const map: Record<Engine.DocState["status"], [string, string]> = {
    queued: ["Waiting…", "bg-muted-foreground/50"],
    parsing: ["Reading…", "bg-muted-foreground/50 animate-pulse"],
    analyzing: ["Analysing…", "bg-muted-foreground/60 animate-pulse"],
    ready: ["Ready", "bg-emerald-500/80"],
    failed: ["Couldn't read", "bg-destructive"],
  };
  const [label, dot] = map[doc.status];
  return (
    <span className="mt-0.5 flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dot)} />
      <span className="truncate">{doc.status === "parsing" && doc.progress ? doc.progress : label}</span>
    </span>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <p className="px-1 text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">{children}</p>;
}

/* ------------------------------------------------------------------ ask anything */

const IDEAS = [
  "What's the latest news about Google?",
  "Latest news on the Federal Reserve",
  "News about Nvidia",
  "What's new with the IRS?",
];

function AskAnything({ lib, ws }: { lib: Lib; ws: Engine.Workspace }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [blocked, setBlocked] = useState<string[] | null>(null);
  const [asking, setAsking] = useState("");
  const last = useRef("");
  const answers = ws.news.slice().reverse();

  async function submit(text: string) {
    const question = text.trim().replace(/\s+/g, " ");
    if (!question || busy) return;
    last.current = question;
    setAsking(question);
    setBusy(true);
    setStatus("Searching recent news…");
    setError(null);
    setBlocked(null);
    try {
      const out = await ws.askNews(question, setStatus);
      if (out.blocked) setBlocked(out.reasons);
      else setQ("");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      setStatus("");
    }
  }

  return (
    <div className="space-y-5">
      <Card className="p-6 sm:p-8">
        <h1 className="metal-text text-3xl font-semibold tracking-[-0.028em] sm:text-4xl">Ask anything</h1>
        <p className="mt-2 max-w-xl text-[0.9375rem] leading-relaxed text-muted-foreground">
          Get the latest news on a company, person or topic, with links to every article. To work with a document, add one on
          the left.
        </p>
        <form
          className="mt-6"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(q);
          }}
        >
          <label htmlFor="ask-q" className="sr-only">
            Your question
          </label>
          <div className="flex items-end gap-2 rounded-3xl border border-border bg-card/80 p-2 pl-5 focus-within:ring-2 focus-within:ring-ring/40">
            <textarea
              id="ask-q"
              rows={2}
              maxLength={300}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void submit(q);
                }
              }}
              placeholder="e.g. What's the latest news about Google?"
              className="min-h-[52px] flex-1 resize-none bg-transparent py-2 text-[0.9375rem] outline-none placeholder:text-muted-foreground/60"
            />
            <Button type="submit" disabled={busy || !q.trim()} aria-label="Ask">
              <Send className="h-4 w-4" strokeWidth={1.8} />
              <span className="hidden sm:inline">Ask</span>
            </Button>
          </div>
        </form>
        <div className="mt-4 flex flex-wrap gap-2">
          {IDEAS.map((t) => (
            <button
              key={t}
              type="button"
              disabled={busy}
              onClick={() => {
                setQ(t);
                void submit(t);
              }}
              className="rounded-full border border-border/80 bg-card/50 px-3.5 py-1.5 text-[0.8125rem] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-45"
            >
              {t}
            </button>
          ))}
        </div>
        <p className="mt-5 text-xs leading-relaxed text-muted-foreground">
          Only the topic of your question is sent, to the GDELT news index, Hacker News search and Wikipedia; never your documents. Questions that
          look like they contain account numbers or other personal details are blocked.
        </p>
      </Card>

      {blocked ? (
        <Notice tone="warn" title="Not sent — this looks like it contains private details">
          <ul className="list-disc pl-5">
            {blocked.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {error ? (
        <ErrorCard lib={lib} error={error} provider="" onRetry={() => void submit(last.current)} onDismiss={() => setError(null)} />
      ) : null}
      {busy ? <ThinkingCard text={`${status} (“${asking}”)`} /> : null}

      {answers.map((a) => (
        <NewsCard key={a.retrievedAt + a.question} answer={a} />
      ))}
    </div>
  );
}

function when(iso: string | null): string {
  if (!iso) return "date not provided";
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  const rel = mins < 60 ? `${Math.max(1, mins)} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })} · ${rel}`;
}

function NewsCard({ answer }: { answer: Engine.NewsAnswer }) {
  return (
    <Card className="settle p-6 sm:p-7">
      <p className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">Question</p>
      <h2 className="mt-1.5 text-lg font-medium tracking-tight">{answer.question}</h2>

      {answer.note ? (
        <div className="mt-4">
          <Notice tone="warn" title={answer.status.gdelt === "ok" ? "Limited results" : "One news source didn't answer"}>
            {answer.note}
          </Notice>
        </div>
      ) : null}
      <div className="mt-5">
        <p className="flex items-center gap-2 text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
          <Clock className="h-3.5 w-3.5" strokeWidth={1.7} />
          Recent reporting · news index · past {answer.windowDays} days · {answer.recent.length} article{answer.recent.length === 1 ? "" : "s"}
        </p>
        {answer.recent.length ? (
          <>
            <p className="mt-2 text-[0.9375rem] leading-relaxed">
              The latest coverage of <strong className="font-medium">{answer.topic}</strong>, newest first. Headlines are shown as
              published; open an article to read it.
            </p>
            <ol className="mt-4 space-y-2">
              {answer.recent.map((r) => (
                <li key={r.url}>
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="metal-edge block rounded-2xl px-4 py-3 transition-colors hover:bg-accent/60"
                  >
                    <span className="block text-[0.9375rem] font-medium leading-snug">{r.title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.75rem] text-muted-foreground">
                      <Globe className="h-3 w-3" strokeWidth={1.7} />
                      <span>{r.domain}</span>
                      <span>· {when(r.date)}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p className="mt-2 text-[0.875rem] text-muted-foreground">
            {answer.status.gdelt === "ok" ? "No articles in the news index for this topic." : "Not available right now."}
          </p>
        )}
      </div>

      {answer.community.length ? (
        <div className="mt-6">
          <p className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            Recently shared on Hacker News · past {answer.windowDays} days · {answer.community.length} · titles as posted there
          </p>
          <ol className="mt-3 space-y-2">
            {answer.community.map((r) => (
              <li key={r.url} className="metal-edge rounded-2xl px-4 py-3">
                <a href={r.url} target="_blank" rel="noopener noreferrer nofollow" className="block text-[0.9375rem] font-medium leading-snug hover:underline">
                  {r.title}
                </a>
                <span className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.75rem] text-muted-foreground">
                  <Globe className="h-3 w-3" strokeWidth={1.7} />
                  <span>{r.domain}</span>
                  <span>· shared on Hacker News {when(r.date)}</span>
                  <span>
                    ·{" "}
                    <a href={r.discussion} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2">
                      {r.points} points, discussion
                    </a>
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {answer.background ? (
        <div className="mt-6 border-t border-border/60 pt-5">
          <p className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">Background · Wikipedia (not news)</p>
          <p className="mt-2 text-[0.875rem] leading-relaxed text-muted-foreground">{answer.background.extract}</p>
          <a href={answer.background.url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-[0.8125rem] underline underline-offset-2">
            {answer.background.title} on Wikipedia
          </a>
        </div>
      ) : null}

      <p className="mt-5 text-[0.6875rem] leading-relaxed text-muted-foreground">
        Retrieved live {new Date(answer.retrievedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} from
        {[answer.status.gdelt === "ok" ? " the GDELT Project news index" : "", answer.status.hn === "ok" ? " Hacker News search" : "", answer.background ? " Wikipedia" : ""]
          .filter(Boolean)
          .join(",")}
        . TAXXY lists headlines and links; it doesn't write or summarise them with AI, and it doesn't vouch for any outlet. Not
        financial advice.
      </p>
    </Card>
  );
}

/** Tiny, safe markdown: paragraphs, headings, lists, tables, **bold** and *italic*. No HTML is ever injected. */
function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let table: string[][] | null = null;
  const flushTable = () => {
    if (!table) return;
    const rows = table;
    table = null;
    const [head, ...body] = rows;
    blocks.push(
      <div key={blocks.length} className="overflow-x-auto">
        <table className="w-full border-collapse text-[0.875rem]">
          {head ? (
            <thead>
              <tr>
                {head.map((c, i) => (
                  <th key={i} className="border-b border-border/80 px-2 py-1.5 text-left text-[0.75rem] font-medium text-muted-foreground">
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {body.map((r, i) => (
              <tr key={i} className="border-b border-border/50 last:border-0">
                {r.map((c, j) => (
                  <td key={j} className={cn("px-2 py-1.5 align-top", /^[-+−‑]?\$?[\d,.]+%?$|^\*\*[-+−‑]?\$?[\d,.]+\*\*$/.test(c) && "whitespace-nowrap text-right tabular-nums")}>
                    {inline(c)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    );
  };
  const flush = () => {
    if (!list) return;
    const items = list.items.map((t, i) => <li key={i}>{inline(t)}</li>);
    blocks.push(
      list.ordered ? (
        <ol key={blocks.length} className="list-decimal space-y-1.5 pl-5">
          {items}
        </ol>
      ) : (
        <ul key={blocks.length} className="list-disc space-y-1.5 pl-5">
          {items}
        </ul>
      ),
    );
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/【[^】]*】/g, "");
    if (line.startsWith("|")) {
      flush();
      if (/^\|[\s:|-]+\|?$/.test(line)) continue; // header separator
      const cells = line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      while (cells.length > 1 && cells[cells.length - 1] === "") cells.pop();
      table = [...(table ?? []), cells];
      continue;
    }
    flushTable();
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const num = /^\d+[.)]\s+(.*)$/.exec(line);
    if (bullet?.[1] !== undefined || num?.[1] !== undefined) {
      const ordered = Boolean(num);
      if (!list || list.ordered !== ordered) {
        flush();
        list = { ordered, items: [] };
      }
      list.items.push((bullet?.[1] ?? num?.[1] ?? "").trim());
      continue;
    }
    flush();
    if (!line || /^\|?[-:| ]+\|?$/.test(line)) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    blocks.push(
      heading ? (
        <p key={blocks.length} className="font-medium">
          {inline(heading[1] ?? "")}
        </p>
      ) : (
        <p key={blocks.length}>{inline(line.replace(/^\||\|$/g, "").replace(/\s*\|\s*/g, " · "))}</p>
      ),
    );
  }
  flush();
  flushTable();
  return <>{blocks}</>;
}

function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
      <strong key={i} className="font-medium">
        {part.slice(2, -2)}
      </strong>
    ) : part.startsWith("*") && part.endsWith("*") && part.length > 2 ? (
      <em key={i}>{part.slice(1, -1)}</em>
    ) : (
      <span key={i}>{part}</span>
    ),
  );
}

/* ------------------------------------------------------------------ document */

type Tab = "breakdown" | "ask" | "export";

function DocumentView({
  lib,
  ws,
  doc,
  openSource,
}: {
  lib: Lib;
  ws: Engine.Workspace;
  doc: Engine.DocState;
  openSource: (ref: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("breakdown");
  const meta = [
    doc.docType,
    doc.pageCount ? `${doc.pageCount} page${doc.pageCount === 1 ? "" : "s"}` : null,
    doc.sheetCount ? `${doc.sheetCount} sheet${doc.sheetCount === 1 ? "" : "s"}` : null,
    doc.origin === "sample" ? "Sample" : null,
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      <Card className="p-6 sm:p-8">
        <p className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">{meta.join(" · ") || "Document"}</p>
        <h1 className="metal-text mt-2 break-words text-2xl font-semibold tracking-[-0.025em] sm:text-3xl">{doc.name}</h1>

        {doc.status === "ready" ? (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Chip tone={doc.resultSource === "precomputed" ? "neutral" : "ok"}>
                {doc.resultSource === "precomputed"
                  ? "Stored example result (made earlier by AI, labelled)"
                  : doc.resultSource === "local"
                    ? "Read in your browser · no AI"
                    : `Live · ${doc.model ?? "AI"}`}
              </Chip>
              {doc.textSource === "ocr" || doc.textSource === "mixed" ? (
                <Chip tone="neutral">
                  <ScanText className="mr-1 h-3 w-3" strokeWidth={1.8} />
                  {doc.textSource === "ocr" ? "Text recognised by OCR" : "Text layer + OCR for scanned pages"}
                </Chip>
              ) : null}
              <Chip tone="neutral">Every figure checked against the file</Chip>
            </div>
            {doc.summary ? <p className="mt-5 max-w-3xl text-[0.9375rem] leading-relaxed text-muted-foreground">{doc.summary}</p> : null}
            <div role="tablist" aria-label="Document views" className="mt-7 inline-flex rounded-full border border-border/80 bg-card/60 p-1">
              {(
                [
                  ["breakdown", "Breakdown"],
                  ["ask", "Ask"],
                  ["export", "Export"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                  className={cn(
                    "rounded-full px-4 py-1.5 text-[0.8125rem] transition-colors",
                    tab === id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </>
        ) : null}
      </Card>

      {doc.status === "failed" ? (
        <ErrorCard lib={lib} error={doc.error} provider={ws.providerOf(doc)} onRetry={() => ws.retry(doc.id)} />
      ) : doc.status !== "ready" ? (
        <ThinkingCard text={doc.progress ?? (doc.status === "analyzing" ? "Reading the figures and checking each one…" : "Opening the file…")} />
      ) : tab === "breakdown" ? (
        <Breakdown doc={doc} openSource={openSource} />
      ) : tab === "ask" ? (
        <DocChat lib={lib} ws={ws} openSource={openSource} />
      ) : (
        <ExportPanel ws={ws} />
      )}
    </div>
  );
}

const CHECK_TONE: Record<Engine.Verification, "ok" | "warn" | "bad" | "neutral"> = {
  found_in_parsed_text: "ok",
  found_in_ocr_text: "neutral",
  recomputed_ok: "ok",
  found_in_transcription: "neutral",
  interpretation: "neutral",
  not_recomputable: "warn",
  quote_not_found: "bad",
  value_not_in_quote: "bad",
  no_source: "bad",
  recompute_mismatch: "bad",
};

function Breakdown({ doc, openSource }: { doc: Engine.DocState; openSource: (ref: string) => void }) {
  const groups = new Map<string, Engine.FieldView[]>();
  for (const f of doc.fields) {
    const key = f.origin === "calculated" ? "Checks and calculations" : prettyCategory(f.category);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return (
    <div className="space-y-5">
      {[...groups.entries()].map(([name, fields]) => (
        <Card key={name} className="p-2 sm:p-3">
          <p className="px-4 pb-2 pt-3 text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">{name}</p>
          <ul className="divide-y divide-border/60">
            {fields.map((f, i) => (
              <li key={i} className="grid gap-2 px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6">
                <div className="min-w-0">
                  <p className="text-sm">{f.label}</p>
                  {f.note ? <p className="mt-0.5 text-xs text-muted-foreground">{f.note}</p> : null}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <Chip tone={CHECK_TONE[f.verification]}>{f.verification_label}</Chip>
                    {/low confidence/.test(f.note ?? "") ? <Chip tone="warn">Couldn't read confidently</Chip> : null}
                    {f.source_ref ? (
                      <button
                        type="button"
                        onClick={() => openSource(f.source_ref ?? "")}
                        className="rounded-full border border-border/80 px-2 py-0.5 text-[0.6875rem] tabular-nums text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        aria-label={`Open source ${f.source_ref}`}
                      >
                        Source {f.source_ref}
                      </button>
                    ) : null}
                    {f.formula ? (
                      <span className="text-[0.6875rem] text-muted-foreground">
                        {f.formula.op}({f.formula.inputs.join(", ")})
                      </span>
                    ) : null}
                  </div>
                </div>
                <p className="whitespace-nowrap text-left text-base font-medium tabular-nums sm:text-right">{formatValue(f.value)}</p>
              </li>
            ))}
          </ul>
        </Card>
      ))}
      {doc.gaps.length ? (
        <Card className="p-6">
          <p className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">Not in the document</p>
          <ul className="mt-3 space-y-2 text-sm">
            {doc.gaps.map((g) => (
              <li key={g.item}>
                <span className="font-medium">{g.item}</span> <span className="text-muted-foreground">— {g.reason}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

function prettyCategory(c: string) {
  const s = c.replace(/[_-]+/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Details";
}

/** Adds thousands separators to plain numbers ("128450.75" → "128,450.75"); leaves everything else alone. */
function formatValue(v: string) {
  const m = /^(-?)(\d+)(\.\d+)?$/.exec(v.trim());
  if (!m) return v;
  return `${m[1] ?? ""}${(m[2] ?? "").replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${m[3] ?? ""}`;
}

function DocChat({ lib, ws, openSource }: { lib: Lib; ws: Engine.Workspace; openSource: (ref: string) => void }) {
  const [q, setQ] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [asking, setAsking] = useState("");
  const last = useRef("");
  const end = useRef<HTMLDivElement>(null);
  const suggested = ws.suggestedFor().filter((s) => !ws.chat.some((m) => m.role === "user" && m.content === s));

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [ws.chat.length, streaming]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || streaming !== null) return;
    last.current = message;
    setAsking(message);
    setError(null);
    setQ("");
    setStreaming("");
    try {
      await ws.ask(message, (t) => setStreaming((s) => (s ?? "") + t));
    } catch (e) {
      setError(e);
      setQ(message);
    } finally {
      setStreaming(null);
    }
  }

  return (
    <Card className="p-6 sm:p-8">
      <p className="text-sm text-muted-foreground">
        Answers quote the documents in this session directly, found by searching their text in your browser (no AI). Open a
        source to see the exact page, sheet or row.
      </p>
      <div className="mt-6 space-y-4" aria-live="polite">
        {ws.chat.map((m, i) => (
          <Bubble key={i} role={m.role}>
            {m.role === "assistant" ? (
              <div className="space-y-3">
                <Markdown text={m.content.replace(/\s*\[([A-Z]\d+)\]/g, "")} />
              </div>
            ) : (
              <p className="whitespace-pre-wrap">{m.content}</p>
            )}
            {m.citations.length ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {m.citations.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => openSource(c)}
                    className="rounded-full border border-border/80 bg-background/60 px-2 py-0.5 text-[0.6875rem] tabular-nums text-muted-foreground hover:text-foreground"
                  >
                    Source {c}
                  </button>
                ))}
              </div>
            ) : null}
            {m.role === "assistant" && m.result_source === "precomputed" ? <p className="mt-2 text-[0.6875rem] text-muted-foreground">Stored example answer (labelled)</p> : null}
            {m.role === "assistant" && m.result_source === "local" ? <p className="mt-2 text-[0.6875rem] text-muted-foreground">Found by searching your document · no AI</p> : null}
          </Bubble>
        ))}
        {streaming !== null ? (
          <>
            <Bubble role="user">
              <p>{asking}</p>
            </Bubble>
            <Bubble role="assistant">
              {streaming ? (
                <div className="space-y-3">
                  <Markdown text={streaming.replace(/\s*\[([A-Z]\d+)\]/g, "")} />
                </div>
              ) : (
                <p className="text-muted-foreground">Thinking…</p>
              )}
            </Bubble>
          </>
        ) : null}
        <div ref={end} />
      </div>
      {error ? (
        <div className="mt-4">
          <ErrorCard lib={lib} error={error} provider={ws.chatProviderId()} onRetry={() => void send(last.current)} onDismiss={() => setError(null)} />
        </div>
      ) : null}
      {suggested.length ? (
        <div className="mt-6 flex flex-wrap gap-2">
          {suggested.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => void send(s)}
              className="rounded-full border border-border/80 bg-card/50 px-3.5 py-1.5 text-[0.8125rem] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {s}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="mt-5 flex items-center gap-2 rounded-full border border-border bg-card/80 p-1.5 pl-5 focus-within:ring-2 focus-within:ring-ring/40"
        onSubmit={(e) => {
          e.preventDefault();
          void send(q);
        }}
      >
        <label htmlFor="doc-q" className="sr-only">
          Ask about your documents
        </label>
        <input
          id="doc-q"
          value={q}
          maxLength={2000}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ask about your documents…"
          className="h-10 min-w-0 flex-1 bg-transparent text-[0.9375rem] outline-none placeholder:text-muted-foreground/60"
        />
        <Button type="submit" size="sm" disabled={!q.trim() || streaming !== null} aria-label="Send">
          <Send className="h-3.5 w-3.5" strokeWidth={1.8} />
        </Button>
      </form>
    </Card>
  );
}

function Bubble({ role, children }: { role: "user" | "assistant"; children: ReactNode }) {
  return (
    <div className={cn("flex", role === "user" ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-3xl px-4 py-3 text-[0.9375rem] leading-relaxed",
          role === "user" ? "bg-primary text-primary-foreground" : "border border-border/70 bg-card/80",
        )}
      >
        {children}
      </div>
    </div>
  );
}

function ExportPanel({ ws }: { ws: Engine.Workspace }) {
  const formats = [
    ["xlsx", "Excel workbook", "Every figure with its source and check"],
    ["csv", "CSV", "One row per figure"],
    ["md", "Markdown report", "Readable summary with sources"],
    ["json", "JSON", "Everything, for developers"],
  ] as const;
  function download(format: (typeof formats)[number][0]) {
    const out = ws.exportReport(format);
    const part: BlobPart = typeof out.body === "string" ? out.body : new Uint8Array(out.body);
    const url = URL.createObjectURL(new Blob([part], { type: out.type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = out.name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <Card className="p-6 sm:p-8">
      <p className="text-sm text-muted-foreground">Download a report of this session. Files you download stay on your device.</p>
      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        {formats.map(([id, title, copy]) => (
          <button
            key={id}
            type="button"
            onClick={() => download(id)}
            className="metal-edge flex items-start gap-3 rounded-2xl border border-border/70 px-4 py-3.5 text-left transition-colors hover:bg-accent/60"
          >
            <Download className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.6} />
            <span>
              <span className="block text-sm font-medium">{title}</span>
              <span className="block text-xs text-muted-foreground">{copy}</span>
            </span>
          </button>
        ))}
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ source panel */

function SourcePanel({ ws, refId, onClose }: { ws: Engine.Workspace; refId: string; onClose: () => void }) {
  const src = ws.source(refId);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Source ${refId}`}>
      <button type="button" aria-label="Close source" className="absolute inset-0 bg-foreground/10 backdrop-blur-[2px]" onClick={onClose} />
      <aside className="surface relative m-3 flex w-full max-w-xl flex-col overflow-hidden rounded-[26px]">
        <div className="flex items-start gap-3 border-b border-border/70 px-6 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">Source {refId}</p>
            <p className="mt-1 truncate text-sm font-medium">{src ? `${src.document_name} · ${src.label}` : "Not found"}</p>
            {src?.origin === "model_transcription" ? (
              <p className="mt-1 text-xs text-muted-foreground">Text read from the image by the AI service, not by TAXXY.</p>
            ) : null}
            {src?.origin === "ocr" ? (
              <p className="mt-1 text-xs text-muted-foreground">Recognised from the page image by OCR in your browser. Highlighted lines were hard to read; check them against the original.</p>
            ) : null}
          </div>
          <button ref={close} type="button" onClick={onClose} className="rounded-full p-2 text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="Close">
            <X className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-6 py-5 font-mono text-[0.75rem] leading-[1.7] text-foreground/85">
          {src ? (
            src.text.split("\n").map((line, i) => {
              const c = src.lineConfidence?.[i];
              const low = c !== undefined && c < 80;
              return (
                <p key={i} className={cn("whitespace-pre-wrap break-words", low && "rounded bg-amber-500/15 px-1")}>
                  {line || "\u00a0"}
                  {c !== undefined ? <span className={cn("ml-2 font-sans text-[0.625rem]", low ? "text-amber-800" : "text-muted-foreground")}>OCR {c}%</span> : null}
                </p>
              );
            })
          ) : (
            <p>This source is no longer in the session.</p>
          )}
        </div>
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------------ shared bits */

function Chip({ tone, children }: { tone: "ok" | "warn" | "bad" | "neutral"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-[0.6875rem]",
        tone === "ok" && "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
        tone === "warn" && "bg-amber-500/12 text-amber-800 dark:text-amber-300",
        tone === "bad" && "bg-destructive/10 text-destructive",
        tone === "neutral" && "bg-accent text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

function ThinkingCard({ text }: { text: string }) {
  return (
    <Card className="p-6">
      <div aria-busy="true">
        <p className="text-sm text-muted-foreground">{text}</p>
        <div className="mt-4 space-y-2.5">
          <div className="shimmer h-3 w-3/4 rounded-full" />
          <div className="shimmer h-3 w-1/2 rounded-full" />
          <div className="shimmer h-3 w-2/3 rounded-full" />
        </div>
      </div>
    </Card>
  );
}

function Notice({ tone, title, children }: { tone: "ok" | "warn" | "bad"; title: string; children?: ReactNode }) {
  return (
    <div
      role={tone === "bad" ? "alert" : "status"}
      className={cn(
        "rounded-3xl border px-5 py-4 text-sm",
        tone === "ok" && "border-emerald-500/25 bg-emerald-500/5",
        tone === "warn" && "border-amber-500/30 bg-amber-500/5",
        tone === "bad" && "border-destructive/30 bg-destructive/5",
      )}
    >
      <p className="font-medium">{title}</p>
      {children ? <div className="mt-1 text-muted-foreground">{children}</div> : null}
    </div>
  );
}

function ErrorCard({
  lib,
  error,
  provider,
  onRetry,
  onDismiss,
  compact = false,
}: {
  lib: Lib;
  error: unknown;
  provider: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  compact?: boolean;
}) {
  const f = lib.toFriendly(error, provider);
  return (
    <div role="alert" className={cn("rounded-3xl border border-destructive/25 bg-destructive/5", compact ? "px-4 py-3" : "px-5 py-4")}>
      <div className="flex items-start gap-3">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" strokeWidth={1.8} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{f.title}</p>
          <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted-foreground">{f.message}</p>
          {f.hint ? <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted-foreground">{f.hint}</p> : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {f.retryable && onRetry ? (
              <Button size="sm" variant="quiet" onClick={onRetry}>
                <RotateCw className="h-3.5 w-3.5" strokeWidth={1.8} />
                Retry
              </Button>
            ) : null}
            {onDismiss ? (
              <Button size="sm" variant="ghost" onClick={onDismiss}>
                Dismiss
              </Button>
            ) : null}
            <span className="text-[0.6875rem] text-muted-foreground">Ref {f.ref}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

