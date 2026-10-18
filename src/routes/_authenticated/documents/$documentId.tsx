import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, ChevronUp, Search as SearchIcon, X } from "lucide-react";
import { Card, PageHeader, Skeleton, Empty, Confidence, Button } from "@/components/kit";
import { useDocument, useFields, useWorkspaces } from "@/lib/data";
import { supabase } from "@/integrations/supabase/client";
import { EmailReportButton } from "@/components/EmailReportButton";
import {
  CATEGORY_LABELS,
  WORKSPACE_COLORS,
  formatBytes,
  formatDate,
  STATUS_LABELS,
} from "@/lib/format";

export const Route = createFileRoute("/_authenticated/documents/$documentId")({
  head: () => ({
    meta: [
      { title: "Document — TAXXY" },
      {
        name: "description",
        content: "Search inside the original document beside its structured data.",
      },
      { property: "og:title", content: "Document — TAXXY" },
      {
        property: "og:description",
        content: "Search inside the original document beside its structured data.",
      },
    ],
  }),
  component: Viewer,
});

type Match = { start: number; end: number };

function findMatches(text: string, query: string): Match[] {
  if (!query.trim() || !text) return [];
  const needle = query.trim().toLowerCase();
  const hay = text.toLowerCase();
  const out: Match[] = [];
  let index = hay.indexOf(needle);
  while (index !== -1 && out.length < 500) {
    out.push({ start: index, end: index + needle.length });
    index = hay.indexOf(needle, index + needle.length);
  }
  return out;
}

function Viewer() {
  const { documentId } = Route.useParams();
  const document_ = useDocument(documentId);
  const fields = useFields(documentId);
  const workspaces = useWorkspaces();
  const queryClient = useQueryClient();

  const [url, setUrl] = useState<string | null>(null);
  const [split, setSplit] = useState(52);
  const [query, setQuery] = useState("");
  const [activeMatch, setActiveMatch] = useState(0);
  const [pane, setPane] = useState<"original" | "text">("original");
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const doc = document_.data;
  const text = doc?.text_content ?? "";
  const hasText = text.length > 0;

  useEffect(() => {
    if (hasText && doc && !doc.mime_type.startsWith("image/") && doc.mime_type !== "application/pdf") {
      setPane("text");
    }
  }, [hasText, doc]);

  useEffect(() => {
    if (!doc?.storage_path) return;
    let live = true;
    supabase.storage
      .from("documents")
      .createSignedUrl(doc.storage_path, 3600)
      .then(({ data }) => {
        if (live) setUrl(data?.signedUrl ?? null);
      });
    return () => {
      live = false;
    };
  }, [doc?.storage_path]);

  useEffect(() => {
    function move(event: PointerEvent) {
      if (!draggingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const pct = ((event.clientX - rect.left) / rect.width) * 100;
      setSplit(Math.min(72, Math.max(28, pct)));
    }
    function up() {
      draggingRef.current = false;
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, []);

  const matches = useMemo(() => findMatches(text, query), [text, query]);

  useEffect(() => setActiveMatch(0), [query]);

  useEffect(() => {
    if (!matches.length) return;
    const node = textRef.current?.querySelector<HTMLElement>(`[data-match="${activeMatch}"]`);
    node?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [activeMatch, matches.length, pane]);

  const step = useCallback(
    (direction: 1 | -1) => {
      if (!matches.length) return;
      setActiveMatch((current) => (current + direction + matches.length) % matches.length);
    },
    [matches.length],
  );

  const jumpToField = useCallback(
    (locator: string | null, value: string) => {
      const candidate = locator && text.toLowerCase().includes(locator.toLowerCase())
        ? locator
        : value;
      setQuery(candidate);
      setPane(hasText ? "text" : "original");
    },
    [text, hasText],
  );

  async function assignWorkspace(workspaceId: string | null) {
    if (!doc) return;
    await supabase.from("documents").update({ workspace_id: workspaceId }).eq("id", doc.id);
    const { data: userData } = await supabase.auth.getUser();
    const target = (workspaces.data ?? []).find((w) => w.id === workspaceId);
    if (userData.user) {
      await supabase.from("activity").insert({
        user_id: userData.user.id,
        document_id: doc.id,
        workspace_id: workspaceId,
        kind: "workspace_assigned",
        title: `${doc.name} moved to ${target?.name ?? "no workspace"}`,
        detail: target
          ? `Assigned to the ${target.name} workspace`
          : "Removed from its workspace",
      });
    }
    await queryClient.invalidateQueries();
  }

  const grouped = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = (fields.data ?? []).filter((f) =>
      !needle ? true : `${f.label} ${f.value}`.toLowerCase().includes(needle),
    );
    const map = new Map<string, typeof matched>();
    for (const field of matched) {
      map.set(field.category, [...(map.get(field.category) ?? []), field]);
    }
    return [...map.entries()];
  }, [fields.data, query]);

  if (document_.isLoading) {
    return <Skeleton className="h-[70vh] w-full rounded-[26px]" />;
  }

  if (!doc) {
    return (
      <Empty
        title="Document not found"
        description="It may have been removed from this workspace."
        action={
          <Link to="/documents">
            <Button size="sm" variant="quiet">
              Back to documents
            </Button>
          </Link>
        }
      />
    );
  }

  return (
    <div className="space-y-7">
      <div>
        <Link
          to="/documents"
          className="inline-flex items-center gap-2 text-[0.8125rem] text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.7} />
          Documents
        </Link>
        <PageHeader
          className="mt-4"
          eyebrow={doc.doc_type ?? STATUS_LABELS[doc.status] ?? "Document"}
          title={doc.name}
          description={
            doc.summary ??
            (doc.status === "failed"
              ? (doc.error_message ?? "This document could not be structured.")
              : "Preparing structured view…")
          }
        />
        <div className="mt-5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span>{formatBytes(doc.size_bytes)}</span>
          <span>·</span>
          <span>{formatDate(doc.created_at)}</span>
          {doc.page_count ? (
            <>
              <span>·</span>
              <span>{doc.page_count} pages</span>
            </>
          ) : null}
          {doc.status === "ready" ? (
            <span className="ml-auto">
              <EmailReportButton documentId={doc.id} />
            </span>
          ) : null}
          <span className={`${doc.status === "ready" ? "" : "ml-auto "}inline-flex items-center gap-2`}>
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                background:
                  WORKSPACE_COLORS[
                    (workspaces.data ?? []).find((w) => w.id === doc.workspace_id)?.color ?? ""
                  ] ?? "var(--silver)",
              }}
            />
            <select
              value={doc.workspace_id ?? ""}
              onChange={(e) => void assignWorkspace(e.target.value || null)}
              className="h-8 rounded-full border border-border bg-transparent px-3 text-xs outline-none transition-colors hover:bg-accent/60"
            >
              <option value="">No workspace</option>
              {(workspaces.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </span>
        </div>
      </div>

      {/* Search across the document and its structured fields */}
      <Card className="flex flex-wrap items-center gap-3 px-5 py-3">
        <SearchIcon className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.6} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
            if (e.key === "Escape") setQuery("");
          }}
          placeholder="Search inside this document"
          className="h-8 min-w-[180px] flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/60"
        />
        {query && (
          <div className="flex items-center gap-1.5">
            <span className="text-xs tabular-nums text-muted-foreground">
              {matches.length ? `${activeMatch + 1} / ${matches.length}` : "0 / 0"}
            </span>
            <button
              aria-label="Previous match"
              onClick={() => step(-1)}
              disabled={!matches.length}
              className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
            <button
              aria-label="Next match"
              onClick={() => step(1)}
              disabled={!matches.length}
              className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
            <button
              aria-label="Clear search"
              onClick={() => setQuery("")}
              className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
          </div>
        )}
      </Card>

      <div ref={containerRef} className="flex flex-col gap-4 lg:h-[74vh] lg:flex-row lg:gap-0">
        <Card
          className="flex h-[52vh] flex-col overflow-hidden p-0 lg:h-full"
          style={{ flexBasis: `${split}%` }}
        >
          {hasText && (
            <div className="flex shrink-0 items-center gap-1 border-b border-border/70 px-3 py-2">
              {(["original", "text"] as const).map((key) => (
                <button
                  key={key}
                  onClick={() => setPane(key)}
                  className={[
                    "h-7 rounded-full px-3 text-[0.6875rem] capitalize transition-colors duration-300",
                    pane === key
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  ].join(" ")}
                >
                  {key === "text" ? "Readable text" : "Original"}
                </button>
              ))}
              {query && (
                <span className="ml-auto text-[0.6875rem] tabular-nums text-muted-foreground">
                  {matches.length} in text
                </span>
              )}
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-hidden">
            {pane === "text" && hasText ? (
              <div
                ref={textRef}
                className="h-full overflow-y-auto whitespace-pre-wrap px-6 py-5 font-mono text-[0.75rem] leading-[1.7] text-foreground/85"
              >
                <HighlightedText text={text} matches={matches} active={activeMatch} />
              </div>
            ) : url ? (
              doc.mime_type.startsWith("image/") ? (
                <img src={url} alt={doc.name} className="h-full w-full object-contain p-4" />
              ) : doc.mime_type === "application/pdf" ? (
                <iframe src={url} title={doc.name} className="h-full w-full" />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
                  <p className="text-sm text-muted-foreground">
                    Preview is not available for {formatBytes(doc.size_bytes)} {doc.mime_type}
                  </p>
                  <a href={url} target="_blank" rel="noreferrer">
                    <Button size="sm" variant="quiet">
                      Open original
                    </Button>
                  </a>
                </div>
              )
            ) : (
              <Skeleton className="h-full w-full rounded-none" />
            )}
          </div>
        </Card>

        <div
          onPointerDown={() => (draggingRef.current = true)}
          className="hidden w-4 shrink-0 cursor-col-resize items-center justify-center lg:flex"
        >
          <span className="h-16 w-[3px] rounded-full bg-border transition-colors hover:bg-foreground/25" />
        </div>

        <Card className="flex min-h-0 flex-1 flex-col overflow-hidden p-0">
          <div className="shrink-0 border-b border-border/70 px-5 py-3 text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            Extracted regions
          </div>

          <div className="min-h-0 flex-1 space-y-7 overflow-y-auto px-5 py-6">
            {fields.isLoading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-20 w-full rounded-2xl" />
              ))
            ) : grouped.length ? (
              grouped.map(([category, rows]) => (
                <section key={category}>
                  <h3 className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
                    {CATEGORY_LABELS[category] ?? category}
                  </h3>
                  <div className="mt-3 space-y-2">
                    {rows.map((field) => {
                      const linked =
                        hasText &&
                        (field.locator
                          ? text.toLowerCase().includes(field.locator.toLowerCase())
                          : text.toLowerCase().includes(field.value.toLowerCase()));
                      return (
                        <button
                          key={field.id}
                          onClick={() => jumpToField(field.locator, field.value)}
                          className="metal-edge block w-full rounded-2xl px-3.5 py-3 text-left transition-colors duration-300 hover:bg-accent/60"
                        >
                          <div className="flex items-baseline justify-between gap-4">
                            <span className="truncate text-xs text-muted-foreground">
                              {field.label}
                            </span>
                            <span className="shrink-0 text-sm tabular-nums">{field.value}</span>
                          </div>
                          <div className="mt-2 flex items-center justify-between gap-3">
                            <span className="flex items-center gap-2 text-[0.6875rem] text-muted-foreground/80">
                              {field.page_number ? <span>Page {field.page_number}</span> : null}
                              {linked && <span>Highlight in document</span>}
                            </span>
                            <Confidence value={field.confidence} />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))
            ) : (
              <Empty
                title={query ? "No matching fields" : "Nothing structured yet"}
                description={
                  query
                    ? "Try a different value, label or vendor."
                    : "This document has no extracted data."
                }
              />
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

function HighlightedText({
  text,
  matches,
  active,
}: {
  text: string;
  matches: Match[];
  active: number;
}) {
  if (!matches.length) return <>{text}</>;

  const parts: React.ReactNode[] = [];
  let cursor = 0;

  matches.forEach((match, index) => {
    if (match.start > cursor) parts.push(text.slice(cursor, match.start));
    parts.push(
      <mark
        key={`${match.start}-${index}`}
        data-match={index}
        className={[
          "rounded-[4px] px-0.5 transition-all duration-300",
          index === active
            ? "bg-[color-mix(in_oklab,var(--rose)_45%,transparent)] text-foreground shadow-[var(--shadow-quiet)] ring-1 ring-[color-mix(in_oklab,var(--rose)_60%,transparent)]"
            : "bg-[color-mix(in_oklab,var(--champagne)_35%,transparent)] text-foreground",
        ].join(" ")}
      >
        {text.slice(match.start, match.end)}
      </mark>,
    );
    cursor = match.end;
  });

  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}
