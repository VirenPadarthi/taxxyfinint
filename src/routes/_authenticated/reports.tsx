import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, PageHeader, Skeleton, Empty, Button } from "@/components/kit";
import { useDocuments, useFields, useReports, useWorkspaces } from "@/lib/data";
import { supabase } from "@/integrations/supabase/client";
import { CATEGORY_LABELS, formatRelative } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/reports")({
  head: () => ({
    meta: [
      { title: "Reports — TAXXY" },
      { name: "description", content: "Generate summaries, CSV, Excel and PDF exports." },
      { property: "og:title", content: "Reports — TAXXY" },
      {
        property: "og:description",
        content: "Generate summaries, CSV, Excel and PDF exports.",
      },
    ],
  }),
  component: Reports,
});

const FORMATS = [
  { key: "summary", label: "Summary", copy: "A written overview of everything structured." },
  { key: "csv", label: "CSV", copy: "Flat rows for spreadsheets and ledgers." },
  { key: "excel", label: "Excel", copy: "Tabular export ready for Excel." },
  { key: "pdf", label: "PDF", copy: "A printable statement of extracted data." },
  { key: "dashboard", label: "Dashboard", copy: "A snapshot of workspace metrics." },
] as const;

function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function Reports() {
  const documents = useDocuments();
  const fields = useFields();
  const reports = useReports();
  const workspaces = useWorkspaces();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  async function generate(format: (typeof FORMATS)[number]) {
    setBusy(format.key);
    const docs = documents.data ?? [];
    const rows = fields.data ?? [];
    const byDoc = new Map(docs.map((d) => [d.id, d.name]));
    const stamp = new Date().toISOString().slice(0, 10);

    const summary = `${docs.length} documents, ${rows.length} structured fields across ${
      workspaces.data?.length ?? 0
    } workspaces.`;

    if (format.key === "csv" || format.key === "excel") {
      const header = "Document,Category,Label,Value,Confidence";
      const body = rows
        .map((f) =>
          [
            byDoc.get(f.document_id) ?? "",
            CATEGORY_LABELS[f.category] ?? f.category,
            f.label,
            f.value,
            f.confidence.toFixed(2),
          ]
            .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
            .join(","),
        )
        .join("\n");
      download(
        `taxxy-${format.key}-${stamp}.csv`,
        `${header}\n${body}`,
        "text/csv;charset=utf-8",
      );
    } else {
      const lines = [
        `TAXXY ${format.label} — ${stamp}`,
        "",
        summary,
        "",
        ...rows.map(
          (f) =>
            `${byDoc.get(f.document_id) ?? "Document"} · ${
              CATEGORY_LABELS[f.category] ?? f.category
            } · ${f.label}: ${f.value}`,
        ),
      ];
      download(`taxxy-${format.key}-${stamp}.txt`, lines.join("\n"), "text/plain;charset=utf-8");
    }

    const { data: userData } = await supabase.auth.getUser();
    if (userData.user) {
      await supabase.from("reports").insert({
        user_id: userData.user.id,
        workspace_id: workspaces.data?.[0]?.id ?? null,
        title: `${format.label} report`,
        format: format.key,
        summary,
      });
      queryClient.invalidateQueries();
    }
    setBusy(null);
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Output"
        title="Reports"
        description="Turn structured data into deliverables your team can share."
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {FORMATS.map((format) => (
          <Card key={format.key} interactive className="flex flex-col p-6">
            <h2 className="text-base tracking-[-0.01em]">{format.label}</h2>
            <p className="mt-2 flex-1 text-[0.8125rem] leading-relaxed text-muted-foreground">
              {format.copy}
            </p>
            <Button
              size="sm"
              variant="quiet"
              className="mt-6 self-start"
              disabled={busy !== null}
              onClick={() => void generate(format)}
            >
              {busy === format.key ? "Generating…" : "Generate"}
            </Button>
          </Card>
        ))}
      </div>

      <div>
        <h2 className="mb-4 text-sm font-medium tracking-tight">Generated</h2>
        {reports.isLoading ? (
          <Skeleton className="h-24 w-full rounded-3xl" />
        ) : reports.data?.length ? (
          <div className="space-y-2.5">
            {reports.data.map((report) => (
              <Card key={report.id} className="flex items-center justify-between gap-4 p-5">
                <div className="min-w-0">
                  <p className="truncate text-sm">{report.title}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {report.summary}
                  </p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatRelative(report.created_at)}
                </span>
              </Card>
            ))}
          </div>
        ) : (
          <Empty title="No reports yet" description="Generate one above to see it here." />
        )}
      </div>
    </div>
  );
}
