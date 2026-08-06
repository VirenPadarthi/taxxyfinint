import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Card, PageHeader, Skeleton, Empty, Button } from "@/components/kit";
import { useDocuments } from "@/lib/data";
import { formatBytes, formatRelative, STATUS_LABELS } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/documents/")({
  head: () => ({
    meta: [
      { title: "Documents — TAXXY" },
      { name: "description", content: "Every financial document in your workspace." },
      { property: "og:title", content: "Documents — TAXXY" },
      { property: "og:description", content: "Every financial document in your workspace." },
    ],
  }),
  component: Documents,
});

function Documents() {
  const documents = useDocuments();
  const [query, setQuery] = useState("");

  const rows = (documents.data ?? []).filter((d) =>
    `${d.name} ${d.doc_type ?? ""}`.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Library"
        title="Documents"
        description="Every file you have added, with its structured state."
        action={
          <Link to="/upload">
            <Button>Upload Document</Button>
          </Link>
        }
      />

      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Filter by name or type"
        className="h-11 w-full max-w-md rounded-2xl border border-border bg-background/60 px-4 text-sm outline-none transition-shadow placeholder:text-muted-foreground/60 focus:border-ring focus:shadow-[0_0_0_4px_var(--ring-soft)]"
      />

      {documents.isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-[74px] w-full rounded-[22px]" />
          ))}
        </div>
      ) : rows.length ? (
        <div className="space-y-2.5">
          {rows.map((doc) => (
            <Link key={doc.id} to="/documents/$documentId" params={{ documentId: doc.id }}>
              <Card interactive className="flex items-center justify-between gap-5 p-5">
                <div className="min-w-0">
                  <p className="truncate text-sm">{doc.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {doc.doc_type ?? "Unclassified"} · {formatBytes(doc.size_bytes)} ·{" "}
                    {formatRelative(doc.created_at)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-4">
                  {doc.confidence != null && (
                    <span className="hidden text-xs tabular-nums text-muted-foreground sm:block">
                      {Math.round(doc.confidence * 100)}%
                    </span>
                  )}
                  <span className="rounded-full border border-border px-2.5 py-1 text-[0.6875rem] text-muted-foreground">
                    {STATUS_LABELS[doc.status] ?? doc.status}
                  </span>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      ) : (
        <Empty
          title={query ? "Nothing matches" : "No documents yet"}
          description={
            query
              ? "Try a different name or document type."
              : "Upload an invoice, statement or tax document to begin."
          }
          action={
            !query ? (
              <Link to="/upload">
                <Button size="sm" variant="quiet">
                  Upload Document
                </Button>
              </Link>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
