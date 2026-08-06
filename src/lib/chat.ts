import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import type { UIMessage } from "ai";

export type ThreadRow = {
  id: string;
  title: string;
  document_id: string | null;
  created_at: string;
  updated_at: string;
};

export function useThreads() {
  return useQuery({
    queryKey: ["chat_threads"],
    queryFn: async (): Promise<ThreadRow[]> => {
      const { data, error } = await supabase
        .from("chat_threads")
        .select("id, title, document_id, created_at, updated_at")
        .order("updated_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });
}

export function useThreadMessages(threadId: string | undefined) {
  return useQuery({
    queryKey: ["chat_messages", threadId],
    enabled: Boolean(threadId),
    queryFn: async (): Promise<UIMessage[]> => {
      const { data, error } = await supabase
        .from("chat_messages")
        .select("id, role, parts")
        .eq("thread_id", threadId as string)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []).map((row) => ({
        id: row.id,
        role: row.role as UIMessage["role"],
        parts: (row.parts ?? []) as UIMessage["parts"],
      }));
    },
  });
}

export async function createThread(options?: { title?: string; documentId?: string }) {
  const { data: userData } = await supabase.auth.getUser();
  const user = userData.user;
  if (!user) throw new Error("Not signed in");

  const { data, error } = await supabase
    .from("chat_threads")
    .insert({
      user_id: user.id,
      title: options?.title ?? "New conversation",
      document_id: options?.documentId ?? null,
    })
    .select("id")
    .single();

  if (error || !data) throw error ?? new Error("Could not start a conversation");
  return data.id;
}

export async function renameThreadFromText(threadId: string, text: string) {
  const title = text.trim().replace(/\s+/g, " ").slice(0, 60);
  if (!title) return;
  await supabase.from("chat_threads").update({ title }).eq("id", threadId);
}

export async function deleteThread(threadId: string) {
  await supabase.from("chat_threads").delete().eq("id", threadId);
}
