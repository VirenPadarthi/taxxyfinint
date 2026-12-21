import { LegalLinks } from "@/components/LegalPage";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Atmosphere } from "@/components/Atmosphere";
import { Button } from "@/components/kit";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "TAXXY — Financial Intelligence Without the Busywork" },
      {
        name: "description",
        content:
          "Turn invoices, tax documents, financial statements and reports into structured, searchable business data in seconds.",
      },
      { property: "og:title", content: "TAXXY — Financial Intelligence Without the Busywork" },
      {
        property: "og:description",
        content:
          "Turn invoices, tax documents, financial statements and reports into structured, searchable business data in seconds.",
      },
    ],
  }),
  component: Landing,
});

function Landing() {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSignedIn(Boolean(data.session)));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) =>
      setSignedIn(Boolean(session)),
    );
    return () => sub.subscription.unsubscribe();
  }, []);

  return (
    <div className="relative min-h-screen overflow-hidden">
      <Atmosphere />

      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-7">
        <span className="text-sm font-semibold tracking-[0.28em]">TAXXY</span>
        {signedIn ? (
          <Link to="/dashboard">
            <Button variant="quiet" size="sm">
              Open workspace
            </Button>
          </Link>
        ) : (
          <Link to="/auth">
            <Button variant="ghost" size="sm">
              Sign in
            </Button>
          </Link>
        )}
      </header>

      <section className="mx-auto flex min-h-[calc(100vh-92px)] w-full max-w-4xl flex-col justify-center px-6 pb-24">
        <p
          className="rise mb-8 text-[0.6875rem] font-medium uppercase tracking-[0.22em] text-muted-foreground"
          style={{ animationDelay: "40ms" }}
        >
          Financial document workspace
        </p>

        <h1
          className="rise text-[2.75rem] font-semibold leading-[1.06] tracking-[-0.03em] sm:text-6xl md:text-[4.5rem]"
          style={{ animationDelay: "120ms" }}
        >
          <span className="metal-text">Financial Intelligence.</span>
          <br />
          <span className="text-muted-foreground">Without the Busywork.</span>
        </h1>

        <p
          className="rise mt-8 max-w-2xl text-lg leading-relaxed text-muted-foreground"
          style={{ animationDelay: "220ms" }}
        >
          Transform invoices, tax documents, financial statements and reports into
          structured insights in seconds.
        </p>

        <div
          className="rise mt-12 flex flex-wrap items-center gap-3"
          style={{ animationDelay: "320ms" }}
        >
          <Link to={signedIn ? "/upload" : "/try"}>
            <Button size="lg">Upload Document</Button>
          </Link>
          <Link to={signedIn ? "/dashboard" : "/try"}>
            <Button size="lg" variant="quiet">
              {signedIn ? "Open workspace" : "Try it free — no account"}
            </Button>
          </Link>
        </div>
        {signedIn ? null : (
          <p className="rise mt-4 text-[0.8125rem] text-muted-foreground" style={{ animationDelay: "360ms" }}>
            Try it without signing up. Your session is private and deleted when you're done.
          </p>
        )}

        <dl
          className="rise mt-24 grid max-w-2xl grid-cols-1 gap-x-12 gap-y-8 border-t border-border/60 pt-10 sm:grid-cols-3"
          style={{ animationDelay: "420ms" }}
        >
          {[
            ["Structured in seconds", "Every figure, date and counterparty organized on arrival."],
            ["Built for finance teams", "Workspaces, reports and audit history as standard."],
            ["Private by default", "Your documents remain yours, encrypted and access-scoped."],
          ].map(([title, copy]) => (
            <div key={title}>
              <dt className="text-sm font-medium tracking-tight">{title}</dt>
              <dd className="mt-2 text-[0.8125rem] leading-relaxed text-muted-foreground">
                {copy}
              </dd>
            </div>
          ))}
        </dl>
        <div className="mt-16"><LegalLinks /></div>
      </section>
    </div>
  );
}
