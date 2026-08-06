import { createFileRoute, Link } from "@tanstack/react-router";
import { useDeferredValue, useMemo, useState } from "react";
import { Search as SearchIcon, X } from "lucide-react";
import { Card, PageHeader, Empty, Confidence } from "@/components/kit";
import { useDocuments, useFields } from "@/lib/data";
import { CATEGORIES, CATEGORY_LABELS, formatRelative } from "@/lib/format";
import { scopeToWorkspace, useActiveWorkspace } from "@/lib/workspace";

export const Route = createFileRoute("/_authenticated/search")({
  head: () => ({
    meta: [
      { title: "Search — TAXXY" },
      {
        name: "description",
        content:
          "Ask in plain language and filter by vendor, client, date or category across every document.",
      },
      { property: "og:title", content: "Search — TAXXY" },
      {
        property: "og:description",
        content:
          "Ask in plain language and filter by vendor, client, date or category across every document.",
      },
    ],
  }),
  component: SearchPage,
});

const EXAMPLES = [
  "invoices from last month",
  "tax paid this year",
  "payments over 1000",
  "vendors last quarter",
  "expenses under 250",
];

const STOP = new Set([
  "the","a","an","of","in","on","for","from","to","and","or","is","was","were","how",
  "much","did","we","pay","paid","show","me","all","my","our","with","by","at","last",
  "this","past","over","under","above","below","than","more","less","between","total",
  "what","which","are","be","has","have",
]);

type Parsed = {
  categories: string[];
  since: Date | null;
  until: Date | null;
  min: number | null;
  max: number | null;
  terms: string[];
  labels: string[];
};

const CATEGORY_SYNONYMS: Record<string, string> = {
  invoice: "vendors",
  invoices: "vendors",
  vendor: "vendors",
  vendors: "vendors",
  supplier: "vendors",
  suppliers: "vendors",
  client: "clients",
  clients: "clients",
  customer: "clients",
  customers: "clients",
  tax: "taxes",
  taxes: "taxes",
  vat: "taxes",
  income: "income",
  revenue: "income",
  sales: "income",
  expense: "expenses",
  expenses: "expenses",
  cost: "expenses",
  costs: "expenses",
  spend: "expenses",
  asset: "assets",
  assets: "assets",
  liability: "liabilities",
  liabilities: "liabilities",
  debt: "liabilities",
  payment: "payments",
  payments: "payments",
  paid: "payments",
  date: "dates",
  dates: "dates",
  due: "dates",
};

function numeric(value: string) {
  const clean = value.replace(/[^0-9.,-]/g, "").replace(/,/g, "");
  const parsed = Number.parseFloat(clean);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseQuery(raw: string): Parsed {
  const query = raw.toLowerCase();
  const now = new Date();
  let since: Date | null = null;
  let until: Date | null = null;

  const startOfMonth = (offset: number) =>
    new Date(now.getFullYear(), now.getMonth() + offset, 1);

  if (/\blast month\b/.test(query)) {
    since = startOfMonth(-1);
    until = startOfMonth(0);
  } else if (/\bthis month\b/.test(query)) {
    since = startOfMonth(0);
  } else if (/\blast quarter\b/.test(query)) {
    const q = Math.floor(now.getMonth() / 3);
    since = new Date(now.getFullYear(), (q - 1) * 3, 1);
    until = new Date(now.getFullYear(), q * 3, 1);
  } else if (/\bthis quarter\b/.test(query)) {
    since = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1);
  } else if (/\bthis year\b/.test(query)) {
    since = new Date(now.getFullYear(), 0, 1);
  } else if (/\blast year\b/.test(query)) {
    since = new Date(now.getFullYear() - 1, 0, 1);
    until = new Date(now.getFullYear(), 0, 1);
  } else if (/\blast week\b|\bpast week\b/.test(query)) {
    since = new Date(Date.now() - 7 * 86400000);
  } else if (/\btoday\b/.test(query)) {
    since = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  const yearMatch = query.match(/\b(20\d{2})\b/);
  if (yearMatch && !since) {
    const year = Number(yearMatch[1]);
    since = new Date(year, 0, 1);
    until = new Date(year + 1, 0, 1);
  }

  let min: number | null = null;
  let max: number | null = null;
  const over = query.match(/\b(?:over|above|more than|greater than|>)\s*([\d.,]+)/);
  if (over?.[1]) min = numeric(over[1]);
  const under = query.match(/\b(?:under|below|less than|<)\s*([\d.,]+)/);
  if (under?.[1]) max = numeric(under[1]);

  const categories = new Set<string>();
  const words = query.split(/[^a-z0-9$€£.,-]+/).filter(Boolean);
  for (const word of words) {
    const mapped = CATEGORY_SYNONYMS[word];
    if (mapped) categories.add(mapped);
  }

  const labels: string[] = [];
  if (since) labels.push(`since ${since.toLocaleDateString()}`);
  if (until) labels.push(`before ${until.toLocaleDateString()}`);
  if (min !== null) labels.push(`over ${min.toLocaleString()}`);
  if (max !== null) labels.push(`under ${max.toLocaleString()}`);

  const terms = words.filter(
    (w) => w.length > 2 && !STOP.has(w) && !CATEGORY_SYNONYMS[w] && !/^\d[\d.,]*$/.test(w),
  );

  return { categories: [...categories], since, until, min, max, terms, labels };
}

function SearchPage() {
  const [raw, setRaw] = useState("");
  const query = useDeferredValue(raw);
  const [pinned, setPinned] = useState<string[]>([]);
  const [entity, setEntity] = useState<string | null>(null);

  const activeWorkspace = useActiveWorkspace();
  const documents = useDocuments();
  const fields = useFields();

  const scopedDocs = useMemo(
    () => scopeToWorkspace(documents.data, activeWorkspace),
    [documents.data, activeWorkspace],
  );
  const scopedIds = useMemo(() => new Set(scopedDocs.map((d) => d.id)), [scopedDocs]);
  const scopedFields = useMemo(
    () => (fields.data ?? []).filter((f) => scopedIds.has(f.document_id)),
    [fields.data, scopedIds],
  );

  const parsed = useMemo(() => parseQuery(query), [query]);
  const categories = useMemo(
    () => [...new Set([...parsed.categories, ...pinned])],
    [parsed.categories, pinned],
  );

  const docDates = useMemo(
    () => new Map(scopedDocs.map((d) => [d.id, new Date(d.created_at)])),
    [scopedDocs],
  );

  const entities = useMemo(() => {
    const names = new Map<string, number>();
    for (const field of scopedFields) {
      if (field.category !== "vendors" && field.category !== "clients") continue;
      names.set(field.value, (names.get(field.value) ?? 0) + 1);
    }
    return [...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  }, [scopedFields]);

  const suggestions = useMemo(() => {
    const needle = raw.trim().toLowerCase();
    if (!needle) return [];
    const seen = new Set<string>();
    const out: { label: string; hint: string }[] = [];
    for (const field of scopedFields) {
      if (out.length >= 6) break;
      const candidate = field.value;
      if (!candidate.toLowerCase().includes(needle) || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push({ label: candidate, hint: CATEGORY_LABELS[field.category] ?? field.category });
    }
    for (const doc of scopedDocs) {
      if (out.length >= 8) break;
      if (!doc.name.toLowerCase().includes(needle) || seen.has(doc.name)) continue;
      seen.add(doc.name);
      out.push({ label: doc.name, hint: "Document" });
    }
    return out;
  }, [raw, scopedFields, scopedDocs]);

  const active =
    Boolean(query.trim()) || categories.length > 0 || Boolean(entity) || parsed.labels.length > 0;

  const matchedFields = useMemo(() => {
    if (!active) return [];
    return scopedFields
      .filter((field) => {
        if (categories.length && !categories.includes(field.category)) return false;
        if (entity && field.value !== entity) {
          const doc = scopedFields.find(
            (f) => f.document_id === field.document_id && f.value === entity,
          );
          if (!doc) return false;
        }
        const created = docDates.get(field.document_id);
        if (parsed.since && created && created < parsed.since) return false;
        if (parsed.until && created && created >= parsed.until) return false;
        if (parsed.min !== null || parsed.max !== null) {
          const amount = numeric(field.value);
          if (amount === null) return false;
          if (parsed.min !== null && amount < parsed.min) return false;
          if (parsed.max !== null && amount > parsed.max) return false;
        }
        if (parsed.terms.length) {
          const hay = `${field.label} ${field.value} ${field.category}`.toLowerCase();
          if (!parsed.terms.some((t) => hay.includes(t))) return false;
        }
        return true;
      })
      .slice(0, 80);
  }, [active, scopedFields, categories, entity, docDates, parsed]);

  const matchedDocs = useMemo(() => {
    if (!active) return [];
    const fromFields = new Set(matchedFields.map((f) => f.document_id));
    return scopedDocs.filter((doc) => {
      const created = new Date(doc.created_at);
      if (parsed.since && created < parsed.since) return false;
      if (parsed.until && created >= parsed.until) return false;
      if (fromFields.has(doc.id)) return true;
      if (!parsed.terms.length) return categories.length === 0 && !entity;
      const hay = `${doc.name} ${doc.doc_type ?? ""} ${doc.summary ?? ""}`.toLowerCase();
      return parsed.terms.some((t) => hay.includes(t));
    });
  }, [active, scopedDocs, matchedFields, parsed, categories, entity]);

  const docNames = useMemo(
    () => new Map(scopedDocs.map((d) => [d.id, d.name])),
    [scopedDocs],
  );

  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow="Find"
        title="Search"
        description="Ask in plain language, then narrow by vendor, client, date or category."
      />

      <div className="relative">
        <div className="surface flex items-center gap-3 rounded-full px-5 py-1 transition-shadow duration-500 focus-within:shadow-[var(--shadow-lift)]">
          <SearchIcon
            className="h-[18px] w-[18px] shrink-0 text-muted-foreground"
            strokeWidth={1.6}
          />
          <input
            autoFocus
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            placeholder="How much tax did we pay last quarter?"
            className="h-12 w-full bg-transparent text-[0.9375rem] outline-none placeholder:text-muted-foreground/60"
          />
          {raw && (
            <button
              aria-label="Clear"
              onClick={() => setRaw("")}
              className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="h-4 w-4" strokeWidth={1.8} />
            </button>
          )}
        </div>

        {suggestions.length > 0 && (
          <Card className="settle absolute inset-x-0 top-[58px] z-20 p-2">
            {suggestions.map((s) => (
              <button
                key={s.label}
                onClick={() => setRaw(s.label)}
                className="flex w-full items-center justify-between gap-4 rounded-2xl px-3.5 py-2.5 text-left transition-colors hover:bg-accent/60"
              >
                <span className="truncate text-[0.8125rem]">{s.label}</span>
                <span className="shrink-0 text-[0.6875rem] text-muted-foreground">{s.hint}</span>
              </button>
            ))}
          </Card>
        )}
      </div>

      {/* Filters */}
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((category) => {
            const on = categories.includes(category);
            return (
              <button
                key={category}
                onClick={() =>
                  setPinned((prev) =>
                    prev.includes(category)
                      ? prev.filter((c) => c !== category)
                      : [...prev, category],
                  )
                }
                className={[
                  "h-8 rounded-full border px-3.5 text-[0.75rem] transition-colors duration-300",
                  on
                    ? "border-transparent bg-primary text-primary-foreground"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                ].join(" ")}
              >
                {CATEGORY_LABELS[category]}
              </button>
            );
          })}
        </div>

        {entities.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {entities.map(([name, count]) => (
              <button
                key={name}
                onClick={() => setEntity(entity === name ? null : name)}
                className={[
                  "h-8 rounded-full border px-3.5 text-[0.75rem] transition-colors duration-300",
                  entity === name
                    ? "border-transparent bg-accent text-foreground"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                ].join(" ")}
              >
                {name}
                <span className="ml-1.5 tabular-nums text-muted-foreground/70">{count}</span>
              </button>
            ))}
          </div>
        )}

        {parsed.labels.length > 0 && (
          <p className="text-[0.75rem] text-muted-foreground">
            Reading your question as: {parsed.labels.join(" · ")}
          </p>
        )}
      </div>

      {!active && (
        <div className="flex flex-wrap gap-2">
          {EXAMPLES.map((s, i) => (
            <button
              key={s}
              onClick={() => setRaw(s)}
              className="rise h-9 rounded-full border border-border px-4 text-[0.8125rem] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              style={{ animationDelay: `${i * 50}ms` }}
            >
              {s}
            </button>
          ))}
        </div>
      )}

      {active && !matchedDocs.length && !matchedFields.length && (
        <Empty title="No matches" description="Try a vendor, amount, date or document name." />
      )}

      {matchedDocs.length > 0 && (
        <section>
          <h2 className="mb-3 text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            Documents · {matchedDocs.length}
          </h2>
          <div className="space-y-2.5">
            {matchedDocs.map((doc) => (
              <Link key={doc.id} to="/documents/$documentId" params={{ documentId: doc.id }}>
                <Card interactive className="flex items-center justify-between gap-4 p-5">
                  <div className="min-w-0">
                    <p className="truncate text-sm">{doc.name}</p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {doc.summary ?? doc.doc_type ?? "Document"}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatRelative(doc.created_at)}
                  </span>
                </Card>
              </Link>
            ))}
          </div>
        </section>
      )}

      {matchedFields.length > 0 && (
        <section>
          <h2 className="mb-3 text-[0.6875rem] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            Data points · {matchedFields.length}
          </h2>
          <Card className="divide-y divide-border/60 p-2">
            {matchedFields.map((field) => (
              <Link
                key={field.id}
                to="/documents/$documentId"
                params={{ documentId: field.document_id }}
                className="block rounded-2xl px-3.5 py-3 transition-colors hover:bg-accent/60"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <span className="truncate text-xs text-muted-foreground">
                    {CATEGORY_LABELS[field.category] ?? field.category} · {field.label}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums">{field.value}</span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-3">
                  <span className="truncate text-[0.6875rem] text-muted-foreground/80">
                    {docNames.get(field.document_id) ?? "Document"}
                  </span>
                  <Confidence value={field.confidence} />
                </div>
              </Link>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}
