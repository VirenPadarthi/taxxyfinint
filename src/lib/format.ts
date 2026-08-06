export function formatBytes(bytes: number) {
  if (!bytes) return "0 KB";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatRelative(value: string) {
  const diff = Date.now() - new Date(value).getTime();
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatDate(value);
}

export const CATEGORIES = [
  "income",
  "expenses",
  "taxes",
  "assets",
  "liabilities",
  "dates",
  "vendors",
  "clients",
  "payments",
] as const;

export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<string, string> = {
  income: "Income",
  expenses: "Expenses",
  taxes: "Taxes",
  assets: "Assets",
  liabilities: "Liabilities",
  dates: "Dates",
  vendors: "Vendors",
  clients: "Clients",
  payments: "Payments",
};

export const WORKSPACE_COLORS: Record<string, string> = {
  ocean: "var(--ocean)",
  moss: "var(--moss)",
  olive: "var(--olive)",
  champagne: "var(--champagne)",
  rose: "var(--rose)",
  silver: "var(--silver)",
};

export const STATUS_LABELS: Record<string, string> = {
  uploaded: "Queued",
  analyzing: "Analyzing",
  structuring: "Structuring",
  ready: "Ready",
  failed: "Needs attention",
};

export const ACTIVITY_LABELS: Record<string, string> = {
  run_started: "Extraction started",
  structured: "Extraction complete",
  run_failed: "Extraction failed",
  output_changed: "Output changed",
  workspace_assigned: "Workspace assigned",
  report: "Report generated",
  uploaded: "Document added",
};

export const ACTIVITY_GROUPS = [
  { key: "extraction", label: "Extraction runs", kinds: ["run_started", "structured", "run_failed"] },
  { key: "workspace", label: "Workspace changes", kinds: ["workspace_assigned"] },
  { key: "output", label: "Output changes", kinds: ["output_changed", "report"] },
] as const;

export function dayKey(value: string) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(date, today)) return "Today";
  if (same(date, yesterday)) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

export function formatTime(value: string) {
  return new Date(value).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}
