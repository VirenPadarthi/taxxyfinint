import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useEffect, useMemo, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputSubmit,
} from "@/components/ai-elements/prompt-input";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { renameThreadFromText } from "@/lib/chat";

const SUGGESTIONS = [
  "Summarise my most recent document",
  "What did I spend the most on?",
  "List every tax figure you found",
  "Which invoices are still unpaid?",
];

export function ChatWindow({
  threadId,
  initialMessages,
  untitled,
}: {
  threadId: string;
  initialMessages: UIMessage[];
  untitled: boolean;
}) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        prepareSendMessagesRequest: async ({ messages }) => {
          const { data } = await supabase.auth.getSession();
          return {
            headers: {
              Authorization: `Bearer ${data.session?.access_token ?? ""}`,
            },
            body: { messages, threadId },
          };
        },
      }),
    [threadId],
  );

  const { messages, sendMessage, status, error } = useChat({
    id: threadId,
    messages: initialMessages,
    transport,
    onFinish: () => {
      void queryClient.invalidateQueries({ queryKey: ["chat_messages", threadId] });
      void queryClient.invalidateQueries({ queryKey: ["chat_threads"] });
    },
  });

  const busy = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (!busy) inputRef.current?.focus();
  }, [busy, threadId]);

  async function send(text: string) {
    const value = text.trim();
    if (!value || busy) return;
    if (untitled && messages.length === 0) {
      await renameThreadFromText(threadId, value);
      void queryClient.invalidateQueries({ queryKey: ["chat_threads"] });
    }
    void sendMessage({ text: value });
  }

  return (
    <div className="surface flex h-[calc(100vh-13rem)] min-h-[30rem] flex-col overflow-hidden rounded-[28px]">
      <Conversation className="flex-1">
        <ConversationContent className="mx-auto w-full max-w-3xl px-2 py-6">
          {messages.length === 0 ? (
            <div className="settle flex flex-col items-center justify-center px-6 py-16 text-center">
              <span className="metal-mark h-12 w-12 rounded-2xl" />
              <h2 className="metal-text mt-6 text-2xl font-semibold tracking-tight">
                Ask about your finances
              </h2>
              <p className="mt-3 max-w-md text-sm leading-relaxed text-muted-foreground">
                Every document you upload becomes context. Ask for totals, dates,
                counterparties or a plain-language summary.
              </p>
              <div className="mt-8 flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    onClick={() => void send(s)}
                    className="press rounded-full border border-border/80 bg-card/60 px-4 py-2 text-[0.8125rem] text-muted-foreground shadow-[var(--shadow-quiet)] transition-colors hover:bg-accent hover:text-foreground hover:shadow-[var(--shadow-soft)]"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((message) => (
              <Message key={message.id} from={message.role} className="rise">
                <MessageContent
                  className={
                    message.role === "user"
                      ? "!bg-primary !text-primary-foreground shadow-[var(--shadow-soft)]"
                      : "bg-transparent px-0 text-foreground"
                  }
                >
                  {message.parts.map((part, i) =>
                    part.type === "text" ? (
                      <MessageResponse key={i}>{part.text}</MessageResponse>
                    ) : null,
                  )}
                </MessageContent>
              </Message>
            ))
          )}

          {status === "submitted" ? (
            <div className="px-4 py-3">
              <Shimmer>Analyzing your workspace...</Shimmer>
            </div>
          ) : null}

          {error ? (
            <p className="px-4 py-3 text-sm text-destructive">
              {error.message?.includes("Daily limit")
                ? error.message
                : "That request could not be completed. Please try again."}
            </p>
          ) : null}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <div className="border-t border-border/70 bg-card/40 p-4 backdrop-blur-md">
        <div className="mx-auto w-full max-w-3xl">
          <PromptInput
            onSubmit={(message, event) => {
              event.preventDefault();
              void send(message.text ?? "");
            }}
          >
            <PromptInputTextarea
              ref={inputRef}
              autoFocus
              placeholder="Ask about a document, a figure or a period..."
            />
            <PromptInputFooter className="justify-end">
              <PromptInputSubmit status={status} disabled={busy} />
            </PromptInputFooter>
          </PromptInput>
        </div>
      </div>
    </div>
  );
}
