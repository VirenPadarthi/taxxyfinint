import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Search as SearchIcon } from "lucide-react";
import { Card, PageHeader, Skeleton, Empty, Confidence, Button } from "@/components/kit";
import { useDocument, useFields } from "@/lib/data";
import { supabase } from "@/integrations/supabase/client";
import { CATEGORY_LABELS, formatBytes, formatDate, STATUS_LABELS } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/documents/$documentId")({
  head: () => ({
    meta: [
      { title: "Document — TAXXY" },
      { name: "description", content: "Original document alongside its structured data." },
      { property: "og:title", content: "Document — TAXXY" },
      {
        property: "og:description",
        content: "Original document alongside its structured data.",
      },
    ],
  }),
  component: Viewer,
});

function Viewer() {
  const { documentId } = Route.useParams();
  const document_ = useDocument(documentId);
  const fields = useFields(documentId);
  const [url, setUrl] = useState<string | null>(null);
  const [split, setSplit] = useState(52);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const doc = document_.data;

  useEffect(() => {
    if (!doc?.storage_path) return;
    let active = true;
    supabase.storage
      .from("documents")
      .createSignedUrl(doc.storage_path, 3600)
      .then(({ data }) => {
        if (active) setUrl(data?.signedUrl ?? null);
      });
    return () => {
      active = false;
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

  const grouped = useMemo(() => {
    const matched = (fields.data ?? []).filter((f) =>
      `${f.label} ${f.value}`.toLowerCase().includes(query.toLowerCase()),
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
      </div>

      <div
        ref={containerRef}
        className="flex flex-col gap-4 lg:h-[74vh] lg:flex-row lg:gap-0"
      >
        <Card
          className="h-[52vh] overflow-hidden p-0 lg:h-full"
          style={{ flexBasis: `${split}%` }}
        >
          {url ? (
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
        </Card>

        <div
          onPointerDown={() => (draggingRef.current = true)}
          className="hidden w-4 shrink-0 cursor-col-resize items-center justify-center lg:flex"
        >
          <span className="h-16 w-[3px] rounded-full bg-border transition-colors hover:bg-foreground/25" />
        </div>

        <Card className="flex min-h-0 flex-1 flex-col overflow-hidden p-0">
          <div className="flex items-center gap-2.5 border-b border-border/70 px-5 py-3.5">
            <SearchIcon className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.6} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search inside this document"
              className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground/60"
            />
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
                    {rows.map((field) => (
                      <div
                        key={field.id}
                        className="rounded-2xl px-3.5 py-3 transition-colors hover:bg-accent/60"
                      >
                        <div className="flex items-baseline justify-between gap-5">
                          <span className="text-xs text-muted-foreground">{field.label}</span>
                          <span className="text-right text-sm tabular-nums">{field.value}</span>
                        </div>
                        <Confidence value={field.confidence} className="mt-2.5" />
                      </div>
                    ))}
                  </div>
                </section>
              ))
            ) : (
              <Empty
                title={query ? "No matches" : "Nothing structured yet"}
                description={
                  query
                    ? "Try another term from the document."
                    : doc.status === "failed"
                      ? (doc.error_message ?? "This document could not be structured.")
                      : "Fields appear here once organizing completes."
                }
              />
            )}
          </div>

          <div className="border-t border-border/70 px-5 py-3 text-xs text-muted-foreground">
            Added {formatDate(doc.created_at)} · {formatBytes(doc.size_bytes)}
          </div>
        </Card>
      </div>
    </div>
  );
}
