import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Search as SearchIcon } from "lucide-react";
import { Card, PageHeader, Empty, Confidence } from "@/components/kit";
import { useDocuments, useFields } from "@/lib/data";
import { CATEGORY_LABELS, formatRelative } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/search")({
  head: () => ({
    meta: [
      { title: "Search — TAXXY" },
      { name: "description", content: "Search across every document and structured field." },
      { property: "og:title", content: "Search — TAXXY" },
      {
        property: "og:description",
        content: "Search across every document and structured field.",
      },
    ],
  }),
  component: SearchPage,
});

const SUGGESTIONS = [
  "Invoices from last month",
  "Total VAT paid",
  "Outstanding payments",
  "Vendors over 1,000",
  "Tax documents this year",
];

function SearchPage() {
  const [query, setQuery] = useState("");
  const documents = useDocuments();
  const fields = useFields();

  const terms = useMemo(
    () => query.toLowerCase().split(/\s+/).filter((t) => t.length > 2),
    [query],
  );

  const matchedDocs = useMemo(() => {
    if (!terms.length) return [];
    return (documents.data ?? []).filter((d) => {
      const haystack = `${d.name} ${d.doc_type ?? ""} ${d.summary ?? ""}`.toLowerCase();
      return terms.some((t) => haystack.includes(t));
    });
  }, [documents.data, terms]);

  const matchedFields = useMemo(() => {
    if (!terms.length) return [];
    return (fields.data ?? [])
      .filter((f) => {
        const haystack = `${f.label} ${f.value} ${f.category}`.toLowerCase();
        return terms.some((t) => haystack.includes(t));
      })
      .slice(0, 40);
  }, [fields.data, terms]);

  const docNames = useMemo(
    () => new Map((documents.data ?? []).map((d) => [d.id, d.name])),
    [documents.data],
  );

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Find"
        title="Search"
        description="Ask in plain language. Everything structured is searchable."
      />

      <div className="surface flex items-center gap-3 rounded-full px-5 py-1 transition-shadow duration-500 focus-within:shadow-[var(--shadow-lift)]">
        <SearchIcon className="h-[18px] w-[18px] shrink-0 text-muted-foreground" strokeWidth={1.6} />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="How much did we pay in tax last quarter?"
          className="h-12 w-full bg-transparent text-[0.9375rem] outline-none placeholder:text-muted-foreground/60"
        />
      </div>

      {!query && (
        <div className="flex flex-wrap gap-2">
          {SUGGESTIONS.map((s, i) => (
            <button
              key={s}
              onClick={() => setQuery(s)}
              className="rise h-9 rounded-full border border-border px-4 text-[0.8125rem] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              style={{ animationDelay: `${i * 50}ms` }}
            >
              {s}
            </button>
          ))}
        </div>
      )}

      {query && !matchedDocs.length && !matchedFields.length && (
        <Empty title="No matches" description="Try a vendor, amount, date or document name." />
      )}

      {matchedDocs.length > 0 && (
        <section>
          <h2 className="mb-3 text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            Documents
          </h2>
          <div className="space-y-2.5">
            {matchedDocs.map((doc) => (
              <Link key={doc.id} to="/documents/$documentId" params={{ documentId: doc.id }}>
                <Card interactive className="flex items-center justify-between gap-4 p-5">
                  <div className="min-w-0">
                    <p className="truncate text-sm">{doc.name}</p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {doc.summary ?? doc.doc_type ?? "Document"}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatRelative(doc.created_at)}
                  </span>
                </Card>
              </Link>
            ))}
          </div>
        </section>
      )}

      {matchedFields.length > 0 && (
        <section>
          <h2 className="mb-3 text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            Data points
          </h2>
          <Card className="divide-y divide-border/60 p-2">
            {matchedFields.map((field) => (
              <Link
                key={field.id}
                to="/documents/$documentId"
                params={{ documentId: field.document_id }}
                className="block rounded-2xl px-3.5 py-3 transition-colors hover:bg-accent/60"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <span className="truncate text-xs text-muted-foreground">
                    {CATEGORY_LABELS[field.category] ?? field.category} · {field.label}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums">{field.value}</span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-3">
                  <span className="truncate text-[0.6875rem] text-muted-foreground/80">
                    {docNames.get(field.document_id) ?? "Document"}
                  </span>
                  <Confidence value={field.confidence} />
                </div>
              </Link>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}
