import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Card, PageHeader, Skeleton, Empty, Confidence, Button } from "@/components/kit";
import { useDocuments, useFields } from "@/lib/data";
import { CATEGORIES, CATEGORY_LABELS } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/extracted")({
  head: () => ({
    meta: [
      { title: "Extracted Data — TAXXY" },
      {
        name: "description",
        content: "Structured income, expenses, taxes and counterparties across your documents.",
      },
      { property: "og:title", content: "Extracted Data — TAXXY" },
      {
        property: "og:description",
        content: "Structured income, expenses, taxes and counterparties across your documents.",
      },
    ],
  }),
  component: Extracted,
});

function Extracted() {
  const fields = useFields();
  const documents = useDocuments();
  const [active, setActive] = useState<string | null>(null);

  const byDoc = useMemo(
    () => new Map((documents.data ?? []).map((d) => [d.id, d.name])),
    [documents.data],
  );

  const grouped = useMemo(() => {
    const map = new Map<string, NonNullable<typeof fields.data>>();
    for (const field of fields.data ?? []) {
      map.set(field.category, [...(map.get(field.category) ?? []), field]);
    }
    return CATEGORIES.map((c) => [c, map.get(c) ?? []] as const).filter(
      ([category, rows]) => rows.length > 0 && (!active || active === category),
    );
  }, [fields.data, active]);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Structured"
        title="Extracted Data"
        description="Every figure, date and counterparty organized by category."
      />

      <div className="flex flex-wrap gap-2">
        <Chip label="All" selected={!active} onClick={() => setActive(null)} />
        {CATEGORIES.map((category) => (
          <Chip
            key={category}
            label={CATEGORY_LABELS[category] ?? category}
            selected={active === category}
            onClick={() => setActive(active === category ? null : category)}
          />
        ))}
      </div>

      {fields.isLoading ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-56 w-full rounded-3xl" />
          ))}
        </div>
      ) : grouped.length ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {grouped.map(([category, rows]) => (
            <Card key={category} interactive className="p-6">
              <div className="flex items-baseline justify-between">
                <h2 className="text-sm font-medium tracking-tight">
                  {CATEGORY_LABELS[category] ?? category}
                </h2>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {rows.length}
                </span>
              </div>
              <div className="mt-4 space-y-1">
                {rows.slice(0, 8).map((field) => (
                  <Link
                    key={field.id}
                    to="/documents/$documentId"
                    params={{ documentId: field.document_id }}
                    className="block rounded-2xl px-3 py-2.5 transition-colors hover:bg-accent/60"
                  >
                    <div className="flex items-baseline justify-between gap-4">
                      <span className="truncate text-xs text-muted-foreground">
                        {field.label}
                      </span>
                      <span className="shrink-0 text-sm tabular-nums">{field.value}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-3">
                      <span className="truncate text-[0.6875rem] text-muted-foreground/80">
                        {byDoc.get(field.document_id) ?? "Document"}
                      </span>
                      <Confidence value={field.confidence} />
                    </div>
                  </Link>
                ))}
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <Empty
          title="Nothing structured yet"
          description="Upload a document and its data will be organized here."
          action={
            <Link to="/upload">
              <Button size="sm" variant="quiet">
                Upload Document
              </Button>
            </Link>
          }
        />
      )}
    </div>
  );
}

function Chip({
  label,
  selected,
  onClick,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={[
        "h-9 rounded-full border px-4 text-[0.8125rem] transition-colors duration-300",
        selected
          ? "border-transparent bg-primary text-primary-foreground"
          : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
      ].join(" ")}
    >
      {label}
    </button>
  );
}
