import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, PageHeader, Button } from "@/components/kit";
import { useProfile } from "@/lib/data";
import { supabase } from "@/integrations/supabase/client";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { deleteMyAccount } from "@/lib/account.functions";
import { LegalLinks } from "@/components/LegalPage";

export const Route = createFileRoute("/_authenticated/settings")({
  head: () => ({
    meta: [
      { title: "Settings — TAXXY" },
      { name: "description", content: "Appearance, account and workspace preferences." },
      { property: "og:title", content: "Settings — TAXXY" },
      { property: "og:description", content: "Appearance, account and workspace preferences." },
    ],
  }),
  component: SettingsPage,
});

function SettingsPage() {
  const profile = useProfile();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [saved, setSaved] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [company, setCompany] = useState("");
  const [savedKey, setSavedKey] = useState<string | null>(null);

  useEffect(() => {
    if (profile.data?.display_name) setName(profile.data.display_name);
  }, [profile.data?.display_name]);

  useEffect(() => {
    if (profile.data?.company_name) setCompany(profile.data.company_name);
  }, [profile.data?.company_name]);

  useEffect(() => {
    const stored = window.localStorage.getItem("taxxy-theme");
    const next = stored === "dark" ? "dark" : "light";
    setTheme(next);
    document.documentElement.classList.toggle("dark", next === "dark");
  }, []);

  function applyTheme(next: "light" | "dark") {
    setTheme(next);
    window.localStorage.setItem("taxxy-theme", next);
    document.documentElement.classList.toggle("dark", next === "dark");
  }

  async function save() {
    if (!profile.data) return;
    await supabase
      .from("profiles")
      .update({ display_name: name })
      .eq("id", profile.data.id);
    queryClient.invalidateQueries({ queryKey: ["profile"] });
    setSaved(true);
    setTimeout(() => setSaved(false), 2200);
  }

  async function updateProfile(patch: Record<string, unknown>, key?: string) {
    if (!profile.data) return;
    await supabase.from("profiles").update(patch as never).eq("id", profile.data.id);
    await queryClient.invalidateQueries({ queryKey: ["profile"] });
    if (key) {
      setSavedKey(key);
      setTimeout(() => setSavedKey(null), 2200);
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Preferences"
        title="Settings"
        description="Keep your workspace exactly the way you like it."
      />

      <Card className="divide-y divide-border/60 p-0">
        <Row title="Display name" description="Shown across your workspace.">
          <div className="flex items-center gap-3">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              className="h-10 w-52 rounded-2xl border border-border bg-background/60 px-4 text-sm outline-none focus:border-ring focus:shadow-[0_0_0_4px_var(--ring-soft)]"
            />
            <Button size="sm" variant="quiet" onClick={save}>
              {saved ? "Saved" : "Save"}
            </Button>
          </div>
        </Row>

        <Row title="Appearance" description="Light for daytime review, dark for late filing.">
          <div className="flex rounded-full border border-border p-1">
            {(["light", "dark"] as const).map((option) => (
              <button
                key={option}
                onClick={() => applyTheme(option)}
                className={[
                  "h-8 rounded-full px-4 text-[0.8125rem] capitalize transition-colors",
                  theme === option
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                ].join(" ")}
              >
                {option}
              </button>
            ))}
          </div>
        </Row>

        <Row title="Email" description="Used for sign-in and notifications.">
          <span className="text-sm text-muted-foreground">{profile.data?.email ?? "—"}</span>
        </Row>

        <Row title="Company name" description="Included in emailed reports.">
          <div className="flex items-center gap-3">
            <input
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder="Company"
              className="h-10 w-52 rounded-2xl border border-border bg-background/60 px-4 text-sm outline-none focus:border-ring focus:shadow-[0_0_0_4px_var(--ring-soft)]"
            />
            <Button size="sm" variant="quiet" onClick={() => updateProfile({ company_name: company }, "company")}>
              {savedKey === "company" ? "Saved" : "Save"}
            </Button>
          </div>
        </Row>

        <Row
          title="Email reports"
          description="Send summaries, extracted data and a slide deck to your sign-up email."
        >
          <Toggle
            on={Boolean(profile.data?.email_reports_enabled)}
            onChange={(v) => updateProfile({ email_reports_enabled: v })}
          />
        </Row>

        {profile.data?.email_reports_enabled ? (
          <Row title="Send after each extraction" description="Email automatically when a document is ready.">
            <Toggle
              on={Boolean(profile.data?.email_after_extraction)}
              onChange={(v) => updateProfile({ email_after_extraction: v })}
            />
          </Row>
        ) : null}

        <Row title="Data retention" description="Documents remain until you delete them.">
          <span className="text-sm text-muted-foreground">Indefinite</span>
        </Row>

        <Row title="Daily limits" description="Fair use per 24 hours.">
          <span className="text-sm text-muted-foreground">10 documents · 60 messages · 15 MB files</span>
        </Row>

        <DeleteAccountRow />
      </Card>
      <LegalLinks />
    </div>
  );
}

function Row({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-5 px-6 py-6">
      <div>
        <p className="text-sm">{title}</p>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className={[
        "relative h-7 w-12 rounded-full border border-border transition-colors",
        on ? "bg-primary" : "bg-muted",
      ].join(" ")}
    >
      <span
        className="absolute top-[2px] rounded-full bg-background shadow transition-transform"
        style={{ height: 22, width: 22, left: 2, transform: on ? "translateX(20px)" : "none" }}
      />
    </button>
  );
}

function DeleteAccountRow() {
  const remove = useServerFn(deleteMyAccount);
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    const res = await remove().catch(() => ({ ok: false as const, message: "Could not delete the account" }));
    if (!res.ok) {
      setBusy(false);
      setError(res.message);
      return;
    }
    await supabase.auth.signOut();
    void navigate({ to: "/", replace: true });
  }

  return (
    <Row
      title="Delete account"
      description={error ?? "Permanently remove your account, documents, conversations and reports."}
    >
      {confirming ? (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="quiet" onClick={() => setConfirming(false)} disabled={busy}>
            Cancel
          </Button>
          <button
            onClick={() => void run()}
            disabled={busy}
            className="h-9 rounded-full bg-destructive px-4 text-[0.8125rem] text-destructive-foreground disabled:opacity-60"
          >
            {busy ? "Deleting..." : "Delete everything"}
          </button>
        </div>
      ) : (
        <Button size="sm" variant="quiet" onClick={() => setConfirming(true)}>
          Delete account
        </Button>
      )}
    </Row>
  );
}
