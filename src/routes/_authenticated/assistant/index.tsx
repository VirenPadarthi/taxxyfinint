import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Skeleton } from "@/components/kit";
import { createThread, useThreads } from "@/lib/chat";

export const Route = createFileRoute("/_authenticated/assistant/")({
  head: () => ({
    meta: [
      { title: "Assistant — TAXXY" },
      {
        name: "description",
        content: "Ask questions about your uploaded documents and extracted financial data.",
      },
      { property: "og:title", content: "Assistant — TAXXY" },
      {
        property: "og:description",
        content: "Ask questions about your uploaded documents and extracted financial data.",
      },
    ],
  }),
  component: AssistantIndex,
});

function AssistantIndex() {
  const threads = useThreads();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const started = useRef(false);

  useEffect(() => {
    if (threads.isLoading || started.current) return;
    started.current = true;

    const existing = threads.data?.[0];
    if (existing) {
      void navigate({
        to: "/assistant/$threadId",
        params: { threadId: existing.id },
        replace: true,
      });
      return;
    }

    void createThread().then(async (id) => {
      await queryClient.invalidateQueries({ queryKey: ["chat_threads"] });
      void navigate({ to: "/assistant/$threadId", params: { threadId: id }, replace: true });
    });
  }, [threads.isLoading, threads.data, navigate, queryClient]);

  return <Skeleton className="h-[70vh] w-full rounded-[28px]" />;
}
