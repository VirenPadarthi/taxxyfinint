import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Card, PageHeader, Button, Skeleton } from "@/components/kit";
import { useProfile, useDocuments, useWorkspaces, useReports } from "@/lib/data";
import { supabase } from "@/integrations/supabase/client";
import { formatDate } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/profile")({
  head: () => ({
    meta: [
      { title: "Profile — TAXXY" },
      { name: "description", content: "Your account and workspace usage at a glance." },
      { property: "og:title", content: "Profile — TAXXY" },
      { property: "og:description", content: "Your account and workspace usage at a glance." },
    ],
  }),
  component: ProfilePage,
});

function ProfilePage() {
  const profile = useProfile();
  const documents = useDocuments();
  const workspaces = useWorkspaces();
  const reports = useReports();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  async function signOut() {
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  const initials = (profile.data?.display_name ?? profile.data?.email ?? "")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Account"
        title="Profile"
        description="Who you are inside this workspace."
        action={
          <Button variant="quiet" onClick={signOut}>
            Sign out
          </Button>
        }
      />

      {profile.isLoading ? (
        <Skeleton className="h-44 w-full rounded-3xl" />
      ) : (
        <Card className="flex flex-wrap items-center gap-6 p-8">
          <span className="flex h-16 w-16 items-center justify-center rounded-full border border-border text-base tracking-[0.06em] text-muted-foreground">
            {initials || "—"}
          </span>
          <div>
            <p className="text-xl tracking-[-0.01em]">
              {profile.data?.display_name ?? "Unnamed"}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">{profile.data?.email}</p>
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Tile label="Documents" value={documents.data?.length ?? 0} />
        <Tile label="Workspaces" value={workspaces.data?.length ?? 0} />
        <Tile label="Reports" value={reports.data?.length ?? 0} />
      </div>

      {documents.data?.length ? (
        <p className="text-xs text-muted-foreground">
          First document added{" "}
          {formatDate(documents.data[documents.data.length - 1]!.created_at)}.
        </p>
      ) : null}
    </div>
  );
}

function Tile({ label, value }: { label: string; value: number }) {
  return (
    <Card interactive className="p-6">
      <p className="text-[0.75rem] font-medium tracking-tight text-muted-foreground">{label}</p>
      <p className="mt-4 text-3xl font-semibold tracking-[-0.03em] tabular-nums">{value}</p>
    </Card>
  );
}
