import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Card, PageHeader, Skeleton, Empty, Button } from "@/components/kit";
import {
  useDocuments,
  useFields,
  useReports,
  useWorkspaces,
  type DocumentRow,
  type FieldRow,
} from "@/lib/data";
import { supabase } from "@/integrations/supabase/client";
import { CATEGORY_LABELS, formatDate, formatRelative } from "@/lib/format";
import { scopeToWorkspace, useActiveWorkspace } from "@/lib/workspace";

export const Route = createFileRoute("/_authenticated/reports")({
  head: () => ({
    meta: [
      { title: "Reports — TAXXY" },
      {
        name: "description",
        content: "Export Summary, CSV, Excel and PDF reports for every processed document.",
      },
      { property: "og:title", content: "Reports — TAXXY" },
      {
        property: "og:description",
        content: "Export Summary, CSV, Excel and PDF reports for every processed document.",
      },
    ],
  }),
  component: Reports,
});

const FORMATS = [
  { key: "summary", label: "Summary", copy: "A written overview of everything structured." },
  { key: "csv", label: "CSV", copy: "Flat rows for spreadsheets and ledgers." },
  { key: "excel", label: "Excel", copy: "A workbook with one sheet per document." },
  { key: "pdf", label: "PDF", copy: "A printable statement of extracted data." },
  { key: "dashboard", label: "Dashboard", copy: "A snapshot of workspace metrics." },
] as const;

type Format = (typeof FORMATS)[number]["key"];

function saveBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function saveText(filename: string, content: string, mime: string) {
  saveBlob(filename, new Blob([content], { type: mime }));
}

function csvCell(value: unknown) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function buildCsv(rows: FieldRow[], names: Map<string, string>) {
  const header = ["Document", "Category", "Label", "Value", "Confidence", "Page"];
  const body = rows.map((f) =>
    [
      names.get(f.document_id) ?? "",
      CATEGORY_LABELS[f.category] ?? f.category,
      f.label,
      f.value,
      f.confidence.toFixed(2),
      f.page_number ?? "",
    ]
      .map(csvCell)
      .join(","),
  );
  return [header.join(","), ...body].join("\n");
}

function buildSummary(docs: DocumentRow[], rows: FieldRow[], scopeLabel: string) {
  const byCategory = new Map<string, number>();
  for (const field of rows) {
    byCategory.set(field.category, (byCategory.get(field.category) ?? 0) + 1);
  }
  const ready = docs.filter((d) => d.status === "ready").length;
  const lines = [
    `TAXXY summary — ${scopeLabel}`,
    `Prepared ${formatDate(new Date().toISOString())}`,
    "",
    `Documents: ${docs.length} (${ready} structured)`,
    `Data points: ${rows.length}`,
    "",
    "By category",
    ...[...byCategory.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([key, count]) => `  ${CATEGORY_LABELS[key] ?? key}: ${count}`),
    "",
    "Documents",
    ...docs.map(
      (doc) =>
        `  ${doc.name} — ${doc.doc_type ?? "Document"} — ${
          rows.filter((f) => f.document_id === doc.id).length
        } data points`,
    ),
  ];
  return lines.join("\n");
}

function Reports() {
  const activeWorkspace = useActiveWorkspace();
  const documents = useDocuments();
  const fields = useFields();
  const reports = useReports();
  const workspaces = useWorkspaces();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<Format | null>(null);
  const [scope, setScope] = useState<string>("all");

  const workspaceDocs = useMemo(
    () => scopeToWorkspace(documents.data, activeWorkspace),
    [documents.data, activeWorkspace],
  );

  const docs = useMemo(
    () => (scope === "all" ? workspaceDocs : workspaceDocs.filter((d) => d.id === scope)),
    [workspaceDocs, scope],
  );

  const docIds = useMemo(() => new Set(docs.map((d) => d.id)), [docs]);
  const rows = useMemo(
    () => (fields.data ?? []).filter((f) => docIds.has(f.document_id)),
    [fields.data, docIds],
  );
  const names = useMemo(() => new Map(docs.map((d) => [d.id, d.name])), [docs]);

  const workspaceName =
    (workspaces.data ?? []).find((w) => w.id === activeWorkspace)?.name ?? "All workspaces";
  const scopeLabel = scope === "all" ? workspaceName : (names.get(scope) ?? "Document");

  async function generate(format: Format) {
    if (!rows.length && !docs.length) return;
    setBusy(format);
    const stamp = new Date().toISOString().slice(0, 10);
    const slug = scopeLabel.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    const base = `taxxy-${slug}-${stamp}`;
    const summary = `${docs.length} documents · ${rows.length} data points · ${scopeLabel}`;
    let content: string | null = null;

    try {
      if (format === "csv") {
        content = buildCsv(rows, names);
        saveText(`${base}.csv`, content, "text/csv;charset=utf-8");
      } else if (format === "excel") {
        const XLSX = await import("xlsx");
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(
          book,
          XLSX.utils.json_to_sheet(
            rows.map((f) => ({
              Document: names.get(f.document_id) ?? "",
              Category: CATEGORY_LABELS[f.category] ?? f.category,
              Label: f.label,
              Value: f.value,
              Confidence: Number(f.confidence.toFixed(2)),
              Page: f.page_number ?? "",
            })),
          ),
          "All data",
        );
        for (const doc of docs.slice(0, 12)) {
          const docRows = rows.filter((f) => f.document_id === doc.id);
          if (!docRows.length) continue;
          XLSX.utils.book_append_sheet(
            book,
            XLSX.utils.json_to_sheet(
              docRows.map((f) => ({
                Category: CATEGORY_LABELS[f.category] ?? f.category,
                Label: f.label,
                Value: f.value,
                Confidence: Number(f.confidence.toFixed(2)),
              })),
            ),
            doc.name.replace(/[\\/?*[\]:]/g, "").slice(0, 28) || "Document",
          );
        }
        const out = XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
        saveBlob(
          `${base}.xlsx`,
          new Blob([out], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
        );
      } else if (format === "pdf") {
        const { jsPDF } = await import("jspdf");
        const pdf = new jsPDF({ unit: "pt", format: "a4" });
        const margin = 56;
        let y = margin;
        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(20);
        pdf.text("TAXXY", margin, y);
        y += 24;
        pdf.setFontSize(12);
        pdf.setTextColor(110);
        pdf.text(`${scopeLabel} · ${formatDate(new Date().toISOString())}`, margin, y);
        y += 14;
        pdf.text(summary, margin, y);
        pdf.setTextColor(20);
        y += 26;

        for (const doc of docs) {
          const docRows = rows.filter((f) => f.document_id === doc.id);
          if (y > 760) {
            pdf.addPage();
            y = margin;
          }
          pdf.setFontSize(13);
          pdf.text(doc.name.slice(0, 70), margin, y);
          y += 14;
          pdf.setFontSize(10);
          pdf.setTextColor(120);
          pdf.text(doc.doc_type ?? "Document", margin, y);
          pdf.setTextColor(20);
          y += 16;
          for (const field of docRows) {
            if (y > 790) {
              pdf.addPage();
              y = margin;
            }
            pdf.setFontSize(10);
            pdf.setTextColor(120);
            pdf.text(
              `${CATEGORY_LABELS[field.category] ?? field.category} · ${field.label}`.slice(0, 60),
              margin,
              y,
            );
            pdf.setTextColor(20);
            pdf.text(String(field.value).slice(0, 40), 540, y, { align: "right" });
            y += 14;
          }
          y += 14;
        }
        pdf.save(`${base}.pdf`);
        content = summary;
      } else if (format === "dashboard") {
        const counts = new Map<string, number>();
        for (const field of rows) {
          counts.set(field.category, (counts.get(field.category) ?? 0) + 1);
        }
        content = [
          `TAXXY dashboard — ${scopeLabel}`,
          "",
          `Documents processed: ${docs.length}`,
          `Structured: ${docs.filter((d) => d.status === "ready").length}`,
          `Data points: ${rows.length}`,
          `Average confidence: ${
            rows.length
              ? `${Math.round((rows.reduce((sum, f) => sum + f.confidence, 0) / rows.length) * 100)}%`
              : "—"
          }`,
          "",
          ...[...counts.entries()].map(([key, count]) => `${CATEGORY_LABELS[key] ?? key}: ${count}`),
        ].join("\n");
        saveText(`${base}-dashboard.txt`, content, "text/plain;charset=utf-8");
      } else {
        content = buildSummary(docs, rows, scopeLabel);
        saveText(`${base}-summary.txt`, content, "text/plain;charset=utf-8");
      }

      const { data: userData } = await supabase.auth.getUser();
      if (userData.user) {
        await supabase.from("reports").insert({
          user_id: userData.user.id,
          workspace_id: activeWorkspace,
          document_id: scope === "all" ? null : scope,
          title: `${FORMATS.find((f) => f.key === format)?.label} — ${scopeLabel}`,
          format,
          summary,
          content,
          row_count: rows.length,
        });
        await supabase.from("activity").insert({
          user_id: userData.user.id,
          workspace_id: activeWorkspace,
          document_id: scope === "all" ? null : scope,
          kind: "report",
          title: `${FORMATS.find((f) => f.key === format)?.label} report generated`,
          detail: summary,
        });
        await queryClient.invalidateQueries();
      }
    } finally {
      setBusy(null);
    }
  }

  function redownload(title: string, format: string, content: string | null) {
    if (!content) return;
    const slug = title.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    if (format === "csv") saveText(`${slug}.csv`, content, "text/csv;charset=utf-8");
    else saveText(`${slug}.txt`, content, "text/plain;charset=utf-8");
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Output"
        title="Reports"
        description="Turn structured data into deliverables your team can share."
      />

      <Card className="flex flex-wrap items-center gap-3 px-5 py-4">
        <span className="text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
          Scope
        </span>
        <select
          value={scope}
          onChange={(e) => setScope(e.target.value)}
          className="h-9 max-w-full rounded-full border border-border bg-transparent px-4 text-[0.8125rem] outline-none transition-colors hover:bg-accent/60"
        >
          <option value="all">{workspaceName} — every document</option>
          {workspaceDocs.map((doc) => (
            <option key={doc.id} value={doc.id}>
              {doc.name}
            </option>
          ))}
        </select>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">
          {docs.length} documents · {rows.length} data points
        </span>
      </Card>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {FORMATS.map((format) => (
          <Card key={format.key} interactive className="flex flex-col p-6">
            <h2 className="metal-text text-base tracking-[-0.018em]">{format.label}</h2>
            <p className="mt-2 flex-1 text-[0.8125rem] leading-relaxed text-muted-foreground">
              {format.copy}
            </p>
            <Button
              size="sm"
              variant="quiet"
              className="mt-6 self-start"
              disabled={busy !== null || !docs.length}
              onClick={() => void generate(format.key)}
            >
              {busy === format.key ? "Preparing…" : "Generate"}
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
              <Card key={report.id} className="flex items-center gap-4 p-5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{report.title}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {report.summary}
                  </p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatRelative(report.created_at)}
                </span>
                {report.content && (
                  <button
                    aria-label="Download again"
                    onClick={() => redownload(report.title, report.format, report.content)}
                    className="shrink-0 rounded-full p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <Download className="h-4 w-4" strokeWidth={1.6} />
                  </button>
                )}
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
