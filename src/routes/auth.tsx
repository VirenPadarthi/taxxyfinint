import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Atmosphere } from "@/components/Atmosphere";
import { Button } from "@/components/kit";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — TAXXY" },
      { name: "description", content: "Access your TAXXY financial document workspace." },
      { property: "og:title", content: "Sign in — TAXXY" },
      { property: "og:description", content: "Access your TAXXY financial document workspace." },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) navigate({ to: "/dashboard", replace: true });
    });
  }, [navigate]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);

    if (mode === "signup") {
      const { data, error: signUpError } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: window.location.origin,
          data: { display_name: name || email.split("@")[0] },
        },
      });
      setBusy(false);
      if (signUpError) return setError(signUpError.message);
      if (!data.session) return setNotice("Check your email to confirm your account.");
      navigate({ to: "/dashboard", replace: true });
      return;
    }

    const { error: signInError } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    setBusy(false);
    if (signInError) return setError(signInError.message);
    navigate({ to: "/dashboard", replace: true });
  }

  async function google() {
    setError(null);
    const result = await lovable.auth.signInWithOAuth("google", {
      redirect_uri: window.location.origin,
    });
    if (result.error) return setError("Google sign-in could not be completed.");
    if (result.redirected) return;
    navigate({ to: "/dashboard", replace: true });
  }

  async function withLovable() {
    setError(null);
    const result = await lovable.auth.signInWithOAuth("lovable", {
      redirect_uri: window.location.origin,
    });
    if (result.error) return setError("Lovable sign-in could not be completed.");
    if (result.redirected) return;
    navigate({ to: "/dashboard", replace: true });
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-5 py-16">
      <Atmosphere />

      <div className="w-full max-w-[420px]">
        <Link to="/" className="text-sm font-semibold tracking-[0.28em]">
          TAXXY
        </Link>

        <div className="surface rise mt-6 rounded-[26px] p-8">
          <h1 className="text-2xl font-semibold tracking-[-0.02em]">
            {mode === "signin" ? "Welcome back" : "Create your workspace"}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {mode === "signin"
              ? "Sign in to continue to your financial workspace."
              : "A private workspace for your financial documents."}
          </p>

          <Button variant="quiet" className="mt-7 w-full justify-center" onClick={google}>
            Continue with Google
          </Button>

          <Button variant="quiet" className="mt-3 w-full justify-center" onClick={withLovable}>
            Continue with Lovable
          </Button>

          <div className="my-6 flex items-center gap-4 text-[0.6875rem] uppercase tracking-[0.18em] text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            or
            <span className="h-px flex-1 bg-border" />
          </div>

          <form onSubmit={submit} className="space-y-3">
            {mode === "signup" && (
              <Field
                label="Name"
                value={name}
                onChange={setName}
                type="text"
                placeholder="Alex Moreau"
              />
            )}
            <Field
              label="Email"
              value={email}
              onChange={setEmail}
              type="email"
              placeholder="you@company.com"
              required
            />
            <Field
              label="Password"
              value={password}
              onChange={setPassword}
              type="password"
              placeholder="••••••••"
              required
            />

            {error && <p className="pt-1 text-sm text-destructive">{error}</p>}
            {notice && <p className="pt-1 text-sm text-muted-foreground">{notice}</p>}

            <Button type="submit" className="mt-2 w-full justify-center" disabled={busy}>
              {busy ? "One moment…" : mode === "signin" ? "Sign in" : "Create account"}
            </Button>
          </form>

          <button
            className="mt-6 w-full text-center text-[0.8125rem] text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => {
              setMode(mode === "signin" ? "signup" : "signin");
              setError(null);
              setNotice(null);
            }}
          >
            {mode === "signin"
              ? "Don't have an account? Create one"
              : "Already have an account? Sign in"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  type,
  placeholder,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type: string;
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[0.75rem] font-medium tracking-tight text-muted-foreground">
        {label}
      </span>
      <input
        type={type}
        value={value}
        required={required}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-full rounded-2xl border border-border bg-background/60 px-4 text-sm outline-none transition-shadow placeholder:text-muted-foreground/60 focus:border-ring focus:shadow-[0_0_0_4px_var(--ring-soft)]"
      />
    </label>
  );
}
