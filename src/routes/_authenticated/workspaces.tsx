import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Check, X, UserPlus } from "lucide-react";
import { Card, PageHeader, Skeleton, Empty, Button } from "@/components/kit";
import { useActivity, useDocuments, useMembers, useReports, useWorkspaces } from "@/lib/data";
import { supabase } from "@/integrations/supabase/client";
import { formatRelative, WORKSPACE_COLORS } from "@/lib/format";
import { setActiveWorkspace, useActiveWorkspace } from "@/lib/workspace";

export const Route = createFileRoute("/_authenticated/workspaces")({
  head: () => ({
    meta: [
      { title: "Workspaces — TAXXY" },
      {
        name: "description",
        content: "Switch between entities and periods, set colours and manage teammates.",
      },
      { property: "og:title", content: "Workspaces — TAXXY" },
      {
        property: "og:description",
        content: "Switch between entities and periods, set colours and manage teammates.",
      },
    ],
  }),
  component: Workspaces,
});

const COLORS = Object.keys(WORKSPACE_COLORS);
const ROLES = ["owner", "editor", "viewer"] as const;

function Workspaces() {
  const workspaces = useWorkspaces();
  const documents = useDocuments();
  const reports = useReports();
  const members = useMembers();
  const activity = useActivity(200);
  const queryClient = useQueryClient();
  const active = useActiveWorkspace();

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState(COLORS[0]!);
  const [expanded, setExpanded] = useState<string | null>(null);

  async function create() {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user || !name.trim()) return;
    const { data } = await supabase
      .from("workspaces")
      .insert({ user_id: userData.user.id, name: name.trim(), color })
      .select("id")
      .single();
    setName("");
    setCreating(false);
    if (data?.id) setActiveWorkspace(data.id);
    await queryClient.invalidateQueries();
  }

  async function recolor(id: string, next: string) {
    await supabase.from("workspaces").update({ color: next }).eq("id", id);
    await queryClient.invalidateQueries({ queryKey: ["workspaces"] });
  }

  const activityByWorkspace = useMemo(() => {
    const map = new Map<string, NonNullable<typeof activity.data>>();
    for (const item of activity.data ?? []) {
      if (!item.workspace_id) continue;
      map.set(item.workspace_id, [...(map.get(item.workspace_id) ?? []), item]);
    }
    return map;
  }, [activity.data]);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Organization"
        title="Workspaces"
        description="Switch context, colour-code entities and invite the people you work with."
        action={
          <Button onClick={() => setCreating((v) => !v)}>
            <Plus className="h-4 w-4" strokeWidth={1.8} />
            New workspace
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => setActiveWorkspace(null)}
          className={[
            "h-9 rounded-full border px-4 text-[0.8125rem] transition-colors duration-300",
            !active
              ? "border-transparent bg-primary text-primary-foreground"
              : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
          ].join(" ")}
        >
          All workspaces
        </button>
        {(workspaces.data ?? []).map((workspace) => (
          <button
            key={workspace.id}
            onClick={() => setActiveWorkspace(workspace.id)}
            className={[
              "inline-flex h-9 items-center gap-2 rounded-full border px-4 text-[0.8125rem] transition-colors duration-300",
              active === workspace.id
                ? "border-transparent bg-primary text-primary-foreground"
                : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
            ].join(" ")}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ background: WORKSPACE_COLORS[workspace.color] ?? "var(--silver)" }}
            />
            {workspace.name}
          </button>
        ))}
      </div>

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
                      "h-6 w-6 rounded-full border transition-transform duration-300",
                      color === key ? "scale-110 border-foreground/40" : "border-border",
                    ].join(" ")}
                    style={{ background: WORKSPACE_COLORS[key] }}
                  />
                ))}
              </div>
            </div>
            <Button onClick={() => void create()}>Create</Button>
          </div>
        </Card>
      )}

      {workspaces.isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-64 w-full rounded-3xl" />
          ))}
        </div>
      ) : workspaces.data?.length ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {workspaces.data.map((workspace) => {
            const files = (documents.data ?? []).filter(
              (d) => d.workspace_id === workspace.id,
            );
            const spaceReports = (reports.data ?? []).filter(
              (r) => r.workspace_id === workspace.id,
            );
            const team = (members.data ?? []).filter((m) => m.workspace_id === workspace.id);
            const recent = (activityByWorkspace.get(workspace.id) ?? []).slice(0, 3);
            const isActive = active === workspace.id;

            return (
              <Card
                key={workspace.id}
                interactive
                className={[
                  "flex flex-col p-6 transition-shadow duration-500",
                  isActive ? "ring-1 ring-ring/40" : "",
                ].join(" ")}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2">
                    {COLORS.map((key) => (
                      <button
                        key={key}
                        aria-label={`Set ${key}`}
                        onClick={() => void recolor(workspace.id, key)}
                        className={[
                          "rounded-full border transition-all duration-300",
                          workspace.color === key
                            ? "h-3.5 w-3.5 border-foreground/40"
                            : "h-2 w-2 border-transparent opacity-40 hover:opacity-100",
                        ].join(" ")}
                        style={{ background: WORKSPACE_COLORS[key] }}
                      />
                    ))}
                  </div>
                  <button
                    onClick={() => setActiveWorkspace(isActive ? null : workspace.id)}
                    className={[
                      "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[0.6875rem] transition-colors duration-300",
                      isActive
                        ? "border-transparent bg-accent text-foreground"
                        : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                    ].join(" ")}
                  >
                    {isActive && <Check className="h-3 w-3" strokeWidth={2} />}
                    {isActive ? "Active" : "Switch"}
                  </button>
                </div>

                <h2 className="mt-4 text-lg tracking-[-0.01em]">{workspace.name}</h2>

                <div className="mt-3 min-h-[3.5rem] space-y-1.5">
                  {recent.length ? (
                    recent.map((item) => (
                      <p
                        key={item.id}
                        className="truncate text-[0.75rem] text-muted-foreground"
                      >
                        {item.title}
                        <span className="text-muted-foreground/70">
                          {" "}
                          · {formatRelative(item.created_at)}
                        </span>
                      </p>
                    ))
                  ) : (
                    <p className="text-[0.75rem] text-muted-foreground">No activity yet</p>
                  )}
                </div>

                <dl className="mt-5 grid grid-cols-3 gap-3 border-t border-border/70 pt-4 text-xs">
                  <Metric label="Files" value={files.length} />
                  <Metric label="Reports" value={spaceReports.length} />
                  <Metric label="Members" value={team.length + 1} />
                </dl>

                <button
                  onClick={() => setExpanded(expanded === workspace.id ? null : workspace.id)}
                  className="mt-5 inline-flex items-center gap-1.5 self-start text-[0.75rem] text-muted-foreground transition-colors hover:text-foreground"
                >
                  <UserPlus className="h-3.5 w-3.5" strokeWidth={1.7} />
                  {expanded === workspace.id ? "Hide members" : "Manage members"}
                </button>

                {expanded === workspace.id && (
                  <Members workspaceId={workspace.id} members={team} />
                )}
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

function Members({
  workspaceId,
  members,
}: {
  workspaceId: string;
  members: { id: string; email: string; name: string | null; role: string }[];
}) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<string>("editor");
  const [error, setError] = useState<string | null>(null);

  async function invite() {
    const clean = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) {
      setError("Enter a valid email address");
      return;
    }
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return;
    const { error: insertError } = await supabase.from("workspace_members").insert({
      workspace_id: workspaceId,
      owner_id: userData.user.id,
      email: clean,
      role,
    });
    if (insertError) {
      setError("That person is already on this workspace");
      return;
    }
    setEmail("");
    setError(null);
    await queryClient.invalidateQueries({ queryKey: ["workspace_members"] });
  }

  async function remove(id: string) {
    await supabase.from("workspace_members").delete().eq("id", id);
    await queryClient.invalidateQueries({ queryKey: ["workspace_members"] });
  }

  async function changeRole(id: string, next: string) {
    await supabase.from("workspace_members").update({ role: next }).eq("id", id);
    await queryClient.invalidateQueries({ queryKey: ["workspace_members"] });
  }

  return (
    <div className="settle mt-4 space-y-2 border-t border-border/70 pt-4">
      {members.map((member) => (
        <div key={member.id} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[0.8125rem]">{member.email}</span>
          <select
            value={member.role}
            onChange={(e) => void changeRole(member.id, e.target.value)}
            className="h-7 rounded-full border border-border bg-transparent px-2 text-[0.6875rem] capitalize outline-none"
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <button
            aria-label={`Remove ${member.email}`}
            onClick={() => void remove(member.id)}
            className="rounded-full p-1 text-muted-foreground transition-colors hover:text-destructive"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
        </div>
      ))}

      <div className="flex items-center gap-2 pt-1">
        <input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void invite()}
          placeholder="teammate@company.com"
          className="h-9 min-w-0 flex-1 rounded-full border border-border bg-background/60 px-3.5 text-[0.8125rem] outline-none focus:border-ring focus:shadow-[0_0_0_4px_var(--ring-soft)]"
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value)}
          className="h-9 rounded-full border border-border bg-transparent px-2 text-[0.6875rem] capitalize outline-none"
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <Button size="sm" variant="quiet" onClick={() => void invite()}>
          Invite
        </Button>
      </div>

      {error && <p className="text-[0.75rem] text-destructive">{error}</p>}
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
