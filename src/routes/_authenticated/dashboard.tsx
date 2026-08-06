import { createFileRoute, Link } from "@tanstack/react-router";
import { FileText, Boxes, Target, FileBarChart } from "lucide-react";
import { Card, Counter, PageHeader, Skeleton, Empty, Button } from "@/components/kit";
import { useActivity, useDocuments, useReports, useWorkspaces } from "@/lib/data";
import { formatRelative } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "Dashboard — TAXXY" },
      { name: "description", content: "An overview of your processed financial documents." },
      { property: "og:title", content: "Dashboard — TAXXY" },
      {
        property: "og:description",
        content: "An overview of your processed financial documents.",
      },
    ],
  }),
  component: Dashboard,
});

function Dashboard() {
  const documents = useDocuments();
  const workspaces = useWorkspaces();
  const activity = useActivity(8);
  const reports = useReports();

  const ready = (documents.data ?? []).filter((d) => d.status === "ready");
  const accuracy = ready.length
    ? Math.round(
        (ready.reduce((sum, d) => sum + (d.confidence ?? 0), 0) / ready.length) * 100,
      )
    : 0;

  const loading = documents.isLoading || workspaces.isLoading;

  return (
    <div className="space-y-10">
      <PageHeader
        eyebrow="Overview"
        title="Dashboard"
        description="Everything currently structured across your workspaces."
        action={
          <Link to="/upload">
            <Button>Upload Document</Button>
          </Link>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {loading ? (
          Array.from({ length: 4 }).map((_, i) => (
            <Card key={i} className="p-6">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="mt-5 h-9 w-20" />
            </Card>
          ))
        ) : (
          <>
            <Stat
              icon={FileText}
              label="Documents Processed"
              value={ready.length}
              hint={`${documents.data?.length ?? 0} total uploaded`}
            />
            <Stat
              icon={Boxes}
              label="Current Workspaces"
              value={workspaces.data?.length ?? 0}
              hint="Active spaces"
            />
            <Stat
              icon={Target}
              label="Extraction Accuracy"
              value={accuracy}
              suffix="%"
              hint="Average field confidence"
            />
            <Stat
              icon={FileBarChart}
              label="Reports Generated"
              value={reports.data?.length ?? 0}
              hint="Across all workspaces"
            />
          </>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.35fr_1fr]">
        <Card className="p-6 sm:p-7">
          <h2 className="text-sm font-medium tracking-tight">Recent documents</h2>
          <div className="mt-5 space-y-1">
            {documents.isLoading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full rounded-2xl" />
              ))
            ) : documents.data?.length ? (
              documents.data.slice(0, 6).map((doc) => (
                <Link
                  key={doc.id}
                  to="/documents/$documentId"
                  params={{ documentId: doc.id }}
                  className="flex items-center justify-between gap-4 rounded-2xl px-3.5 py-3 transition-colors hover:bg-accent/60"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm">{doc.name}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {doc.doc_type ?? "Pending"} · {formatRelative(doc.created_at)}
                    </p>
                  </div>
                  <StatusPill status={doc.status} />
                </Link>
              ))
            ) : (
              <Empty
                title="No documents yet"
                description="Upload an invoice, statement or tax document to begin."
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
        </Card>

        <Card className="p-6 sm:p-7">
          <h2 className="text-sm font-medium tracking-tight">Recent activity</h2>
          <div className="mt-5 space-y-4">
            {activity.isLoading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full rounded-xl" />
              ))
            ) : activity.data?.length ? (
              activity.data.map((item) => (
                <div key={item.id} className="flex gap-3.5">
                  <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-foreground/35" />
                  <div className="min-w-0">
                    <p className="truncate text-[0.8125rem]">{item.title}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {formatRelative(item.created_at)}
                    </p>
                  </div>
                </div>
              ))
            ) : (
              <Empty title="Nothing yet" description="Activity appears here as you work." />
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

function Stat({
  icon: Icon,
  label,
  value,
  suffix,
  hint,
}: {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  value: number;
  suffix?: string;
  hint: string;
}) {
  return (
    <Card interactive className="p-6">
      <div className="flex items-center gap-3">
        <span className="metal-mark h-8 w-8 rounded-xl">
          <Icon className="h-[15px] w-[15px]" strokeWidth={1.6} />
        </span>
        <span className="text-[0.75rem] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          {label}
        </span>
      </div>
      <p className="metal-text mt-5 text-[2.125rem] font-semibold tracking-[-0.03em] tabular-nums">
        <Counter value={value} />
        {suffix}
      </p>
      <p className="mt-1.5 text-xs text-muted-foreground">{hint}</p>
    </Card>
  );
}

export function StatusPill({ status }: { status: string }) {
  const label: Record<string, string> = {
    uploaded: "Queued",
    analyzing: "Analyzing",
    structuring: "Structuring",
    ready: "Ready",
    failed: "Needs attention",
  };
  const active = status === "analyzing" || status === "structuring";
  return (
    <span
      className={[
        "shrink-0 rounded-full border px-2.5 py-1 text-[0.6875rem] tracking-tight",
        status === "ready"
          ? "border-border bg-accent/70 text-foreground"
          : status === "failed"
            ? "border-destructive/25 text-destructive"
            : "border-border text-muted-foreground",
        active ? "animate-pulse" : "",
      ].join(" ")}
    >
      {label[status] ?? status}
    </span>
  );
}
