import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  Play,
  CheckCircle2,
  AlertCircle,
  GitCompareArrows,
  FolderInput,
  FileBarChart,
  UploadCloud,
} from "lucide-react";
import { Card, PageHeader, Skeleton, Empty } from "@/components/kit";
import { useActivity, useDocuments, useWorkspaces } from "@/lib/data";
import {
  ACTIVITY_GROUPS,
  ACTIVITY_LABELS,
  WORKSPACE_COLORS,
  dayKey,
  formatRelative,
  formatTime,
} from "@/lib/format";
import { useActiveWorkspace } from "@/lib/workspace";

export const Route = createFileRoute("/_authenticated/history")({
  head: () => ({
    meta: [
      { title: "History — TAXXY" },
      {
        name: "description",
        content:
          "A chronological record of extraction runs, workspace assignments and output changes.",
      },
      { property: "og:title", content: "History — TAXXY" },
      {
        property: "og:description",
        content:
          "A chronological record of extraction runs, workspace assignments and output changes.",
      },
    ],
  }),
  component: HistoryPage,
});

const ICONS: Record<string, typeof Play> = {
  run_started: Play,
  structured: CheckCircle2,
  run_failed: AlertCircle,
  output_changed: GitCompareArrows,
  workspace_assigned: FolderInput,
  report: FileBarChart,
  uploaded: UploadCloud,
};

function HistoryPage() {
  const activity = useActivity(300);
  const documents = useDocuments();
  const workspaces = useWorkspaces();
  const activeWorkspace = useActiveWorkspace();
  const [group, setGroup] = useState<string | null>(null);

  const docNames = useMemo(
    () => new Map((documents.data ?? []).map((d) => [d.id, d.name])),
    [documents.data],
  );
  const spaces = useMemo(
    () => new Map((workspaces.data ?? []).map((w) => [w.id, w])),
    [workspaces.data],
  );

  const days = useMemo(() => {
    const allowed = group
      ? new Set<string>(ACTIVITY_GROUPS.find((g) => g.key === group)?.kinds ?? [])
      : null;

    const rows = (activity.data ?? []).filter(
      (item) =>
        (!allowed || allowed.has(item.kind)) &&
        (!activeWorkspace || item.workspace_id === activeWorkspace),
    );

    const map = new Map<string, typeof rows>();
    for (const item of rows) {
      const key = dayKey(item.created_at);
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return [...map.entries()];
  }, [activity.data, group, activeWorkspace]);

  const total = days.reduce((sum, [, rows]) => sum + rows.length, 0);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Record"
        title="History"
        description="Every extraction run, workspace assignment and output change, in order."
      />

      <div className="flex flex-wrap items-center gap-2">
        <Chip label="Everything" selected={!group} onClick={() => setGroup(null)} />
        {ACTIVITY_GROUPS.map((g) => (
          <Chip
            key={g.key}
            label={g.label}
            selected={group === g.key}
            onClick={() => setGroup(group === g.key ? null : g.key)}
          />
        ))}
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">
          {total} {total === 1 ? "event" : "events"}
        </span>
      </div>

      {activity.isLoading ? (
        <div className="space-y-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full rounded-2xl" />
          ))}
        </div>
      ) : days.length ? (
        <div className="space-y-10">
          {days.map(([day, rows]) => (
            <section key={day}>
              <div className="sticky top-0 z-10 -mx-1 mb-4 bg-background/70 px-1 py-2 backdrop-blur-xl">
                <h2 className="text-[0.6875rem] font-medium uppercase tracking-[0.2em] text-muted-foreground">
                  {day}
                </h2>
              </div>

              <ol className="relative ml-[15px] border-l border-border/80 pl-8">
                {rows.map((item, index) => {
                  const Icon = ICONS[item.kind] ?? CheckCircle2;
                  const workspace = item.workspace_id ? spaces.get(item.workspace_id) : null;
                  const body = (
                    <Card interactive className="p-4">
                      <div className="flex items-baseline justify-between gap-4">
                        <p className="text-sm">{item.title}</p>
                        <span className="shrink-0 text-[0.6875rem] tabular-nums text-muted-foreground">
                          {formatTime(item.created_at)}
                        </span>
                      </div>
                      {item.detail && (
                        <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-muted-foreground">
                          {item.detail}
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[0.6875rem] text-muted-foreground/80">
                        <span className="rounded-full border border-border px-2 py-0.5">
                          {ACTIVITY_LABELS[item.kind] ?? item.kind}
                        </span>
                        {workspace && (
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{
                                background:
                                  WORKSPACE_COLORS[workspace.color] ?? "var(--silver)",
                              }}
                            />
                            {workspace.name}
                          </span>
                        )}
                        {item.document_id && docNames.get(item.document_id) && (
                          <span className="truncate">{docNames.get(item.document_id)}</span>
                        )}
                        <span>{formatRelative(item.created_at)}</span>
                      </div>
                    </Card>
                  );

                  return (
                    <li
                      key={item.id}
                      className="rise relative pb-3 last:pb-0"
                      style={{ animationDelay: `${Math.min(index, 14) * 35}ms` }}
                    >
                      <span className="metal-mark absolute -left-[47px] top-3 h-6 w-6 rounded-full">
                        <Icon className="h-3 w-3" strokeWidth={1.9} />
                      </span>
                      {item.document_id ? (
                        <Link
                          to="/documents/$documentId"
                          params={{ documentId: item.document_id }}
                        >
                          {body}
                        </Link>
                      ) : (
                        body
                      )}
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      ) : (
        <Empty
          title="Nothing recorded yet"
          description="Runs, assignments and exports will appear here as you work."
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
