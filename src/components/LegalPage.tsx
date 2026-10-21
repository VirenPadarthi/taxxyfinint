import { Link } from "@tanstack/react-router";

export function LegalPage({
  title,
  updated,
  sections,
}: {
  title: string;
  updated: string;
  sections: { heading: string; body: string }[];
}) {
  return (
    <main className="mx-auto max-w-2xl px-6 py-20">
      <Link to="/" className="text-sm text-muted-foreground hover:text-foreground">
        ← TAXXY
      </Link>
      <h1 className="metal-text mt-8 text-4xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-3 text-sm text-muted-foreground">Last updated {updated}</p>
      <div className="mt-12 space-y-10">
        {sections.map((s) => (
          <section key={s.heading}>
            <h2 className="text-lg font-medium tracking-tight">{s.heading}</h2>
            <p className="mt-3 text-[0.9375rem] leading-relaxed text-muted-foreground">{s.body}</p>
          </section>
        ))}
      </div>
    </main>
  );
}

export function LegalLinks() {
  return (
    <div className="flex gap-5 text-xs text-muted-foreground">
      <Link to="/privacy" className="hover:text-foreground">Privacy</Link>
      <Link to="/terms" className="hover:text-foreground">Terms</Link>
    </div>
  );
}
