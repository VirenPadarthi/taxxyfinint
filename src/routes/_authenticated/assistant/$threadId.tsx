import { createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, MessageSquare } from "lucide-react";
import { PageHeader, Skeleton, Button } from "@/components/kit";
import { ChatWindow } from "@/components/ChatWindow";
import { createThread, deleteThread, useThreadMessages, useThreads } from "@/lib/chat";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/assistant/$threadId")({
  head: () => ({
    meta: [
      { title: "Assistant — TAXXY" },
      {
        name: "description",
        content: "A private conversation grounded in your documents and extracted figures.",
      },
      { property: "og:title", content: "Assistant — TAXXY" },
      {
        property: "og:description",
        content: "A private conversation grounded in your documents and extracted figures.",
      },
    ],
  }),
  component: AssistantThread,
});

function AssistantThread() {
  const { threadId } = useParams({ from: "/_authenticated/assistant/$threadId" });
  const threads = useThreads();
  const history = useThreadMessages(threadId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const current = threads.data?.find((t) => t.id === threadId);

  async function startThread() {
    const id = await createThread();
    await queryClient.invalidateQueries({ queryKey: ["chat_threads"] });
    void navigate({ to: "/assistant/$threadId", params: { threadId: id } });
  }

  async function removeThread(id: string) {
    await deleteThread(id);
    await queryClient.invalidateQueries({ queryKey: ["chat_threads"] });
    if (id === threadId) void navigate({ to: "/assistant", replace: true });
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Workspace"
        title="Assistant"
        description="Ask anything about your documents. Answers are grounded in what has already been structured."
        action={
          <Button size="sm" variant="quiet" onClick={() => void startThread()}>
            <Plus className="h-4 w-4" strokeWidth={1.8} />
            New conversation
          </Button>
        }
      />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside className="surface hidden max-h-[calc(100vh-13rem)] flex-col overflow-y-auto rounded-[26px] p-2.5 lg:flex">
          {threads.isLoading ? (
            <div className="space-y-2 p-1">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-11 w-full rounded-2xl" />
              ))}
            </div>
          ) : (
            (threads.data ?? []).map((thread) => (
              <div
                key={thread.id}
                className={cn(
                  "group flex items-center gap-2 rounded-2xl px-2 transition-colors duration-300",
                  thread.id === threadId ? "bg-accent" : "hover:bg-accent/60",
                )}
              >
                <button
                  onClick={() =>
                    navigate({
                      to: "/assistant/$threadId",
                      params: { threadId: thread.id },
                    })
                  }
                  className="flex min-w-0 flex-1 items-center gap-2.5 py-3 text-left"
                >
                  <MessageSquare
                    className="h-[15px] w-[15px] shrink-0 text-muted-foreground"
                    strokeWidth={1.6}
                  />
                  <span className="truncate text-[0.8125rem]">{thread.title}</span>
                </button>
                <button
                  aria-label="Delete conversation"
                  onClick={() => void removeThread(thread.id)}
                  className="shrink-0 rounded-xl p-1.5 text-muted-foreground opacity-0 transition-opacity duration-300 hover:text-destructive group-hover:opacity-100"
                >
                  <Trash2 className="h-[14px] w-[14px]" strokeWidth={1.6} />
                </button>
              </div>
            ))
          )}
        </aside>

        {history.isLoading ? (
          <Skeleton className="h-[calc(100vh-13rem)] w-full rounded-[28px]" />
        ) : (
          <ChatWindow
            key={threadId}
            threadId={threadId}
            initialMessages={history.data ?? []}
            untitled={!current || current.title === "New conversation"}
          />
        )}
      </div>
    </div>
  );
}
