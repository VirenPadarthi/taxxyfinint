import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Card, PageHeader, Skeleton, Empty, Button } from "@/components/kit";
import { useDocuments, useWorkspaces, useReports } from "@/lib/data";
import { supabase } from "@/integrations/supabase/client";
import { formatRelative, WORKSPACE_COLORS } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/workspaces")({
  head: () => ({
    meta: [
      { title: "Workspaces — TAXXY" },
      { name: "description", content: "Separate spaces for each entity, client or period." },
      { property: "og:title", content: "Workspaces — TAXXY" },
      {
        property: "og:description",
        content: "Separate spaces for each entity, client or period.",
      },
    ],
  }),
  component: Workspaces,
});

const COLORS = Object.keys(WORKSPACE_COLORS);

function Workspaces() {
  const workspaces = useWorkspaces();
  const documents = useDocuments();
  const reports = useReports();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState(COLORS[0]!);

  async function create() {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user || !name.trim()) return;
    await supabase
      .from("workspaces")
      .insert({ user_id: userData.user.id, name: name.trim(), color });
    setName("");
    setCreating(false);
    queryClient.invalidateQueries();
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Organization"
        title="Workspaces"
        description="Keep entities, clients and reporting periods cleanly separated."
        action={
          <Button onClick={() => setCreating((v) => !v)}>
            <Plus className="h-4 w-4" strokeWidth={1.8} />
            New workspace
          </Button>
        }
      />

      {creating && (
        <Card className="settle p-6">
          <div className="flex flex-wrap items-end gap-4">
            <label className="min-w-[220px] flex-1">
              <span className="mb-1.5 block text-[0.75rem] font-medium text-muted-foreground">
                Name
              </span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Q1 Filing"
                className="h-11 w-full rounded-2xl border border-border bg-background/60 px-4 text-sm outline-none focus:border-ring focus:shadow-[0_0_0_4px_var(--ring-soft)]"
              />
            </label>
            <div>
              <span className="mb-1.5 block text-[0.75rem] font-medium text-muted-foreground">
                Colour
              </span>
              <div className="flex h-11 items-center gap-2">
                {COLORS.map((key) => (
                  <button
                    key={key}
                    aria-label={key}
                    onClick={() => setColor(key)}
                    className={[
                      "h-6 w-6 rounded-full border transition-transform",
                      color === key ? "scale-110 border-foreground/40" : "border-border",
                    ].join(" ")}
                    style={{ background: WORKSPACE_COLORS[key] }}
                  />
                ))}
              </div>
            </div>
            <Button onClick={create}>Create</Button>
          </div>
        </Card>
      )}

      {workspaces.isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-48 w-full rounded-3xl" />
          ))}
        </div>
      ) : workspaces.data?.length ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {workspaces.data.map((workspace) => {
            const files = (documents.data ?? []).filter(
              (d) => d.workspace_id === workspace.id,
            );
            const latest = files[0];
            return (
              <Card key={workspace.id} interactive className="p-6">
                <span
                  className="block h-2 w-2 rounded-full"
                  style={{ background: WORKSPACE_COLORS[workspace.color] ?? "var(--silver)" }}
                />
                <h2 className="mt-4 text-lg tracking-[-0.01em]">{workspace.name}</h2>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {latest
                    ? `Last activity ${formatRelative(latest.created_at)}`
                    : "No activity yet"}
                </p>
                <dl className="mt-6 grid grid-cols-3 gap-3 border-t border-border/70 pt-4 text-xs">
                  <Metric label="Files" value={files.length} />
                  <Metric label="Reports" value={(reports.data ?? []).length} />
                  <Metric label="Members" value={1} />
                </dl>
              </Card>
            );
          })}
        </div>
      ) : (
        <Empty
          title="No workspaces"
          description="Create a workspace to organize documents by entity or period."
        />
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm tabular-nums">{value}</dd>
    </div>
  );
}
