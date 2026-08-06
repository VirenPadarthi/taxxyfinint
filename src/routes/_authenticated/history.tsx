import { createFileRoute } from "@tanstack/react-router";
import { PageHeader, Skeleton, Empty } from "@/components/kit";
import { useActivity } from "@/lib/data";
import { formatDate, formatRelative } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/history")({
  head: () => ({
    meta: [
      { title: "History — TAXXY" },
      { name: "description", content: "A timeline of everything processed in your workspace." },
      { property: "og:title", content: "History — TAXXY" },
      {
        property: "og:description",
        content: "A timeline of everything processed in your workspace.",
      },
    ],
  }),
  component: HistoryPage,
});

function HistoryPage() {
  const activity = useActivity(100);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Record"
        title="History"
        description="A complete, chronological trail of workspace activity."
      />

      {activity.isLoading ? (
        <div className="space-y-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full rounded-2xl" />
          ))}
        </div>
      ) : activity.data?.length ? (
        <ol className="relative border-l border-border pl-8">
          {activity.data.map((item, index) => (
            <li
              key={item.id}
              className="rise relative pb-9 last:pb-0"
              style={{ animationDelay: `${Math.min(index, 12) * 40}ms` }}
            >
              <span className="absolute -left-[33px] top-[7px] h-1.5 w-1.5 rounded-full bg-foreground/35" />
              <p className="text-sm">{item.title}</p>
              {item.detail && (
                <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted-foreground">
                  {item.detail}
                </p>
              )}
              <p className="mt-1.5 text-xs text-muted-foreground/80">
                {formatRelative(item.created_at)} · {formatDate(item.created_at)}
              </p>
            </li>
          ))}
        </ol>
      ) : (
        <Empty
          title="Nothing recorded yet"
          description="Your document history will build up as you work."
        />
      )}
    </div>
  );
}
