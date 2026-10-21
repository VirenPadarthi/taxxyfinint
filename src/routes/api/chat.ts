import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";
import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { createLovableAiGatewayProvider } from "@/lib/ai-gateway.server";
import { LIMITS, since24h, isOverLimit } from "@/lib/limits";
import type { Database } from "@/integrations/supabase/types";

function createSupabaseFetch(key: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    if (key.startsWith("sb_") && headers.get("Authorization") === `Bearer ${key}`) {
      headers.delete("Authorization");
    }
    headers.set("apikey", key);
    return fetch(input, { ...init, headers });
  };
}

const SYSTEM = `You are the TAXXY workspace assistant: a precise, calm financial analyst embedded in a professional accounting product.

Voice:
- Concise, factual, professional. No hype, no emoji, never mention models, AI, or how you work.
- Use markdown: short paragraphs, tight tables for figures, bullet lists for breakdowns.
- Always ground answers in the workspace context supplied below. If a figure is not present, say so plainly and suggest which document would contain it.
- Round nothing silently: quote values exactly as extracted, keeping currency symbols.`;

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = request.headers.get("authorization") ?? "";
        const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        if (!token || token.split(".").length !== 3) {
          return new Response("Unauthorized", { status: 401 });
        }

        const url = process.env["SUPABASE_URL"];
        const key = process.env["SUPABASE_PUBLISHABLE_KEY"];
        const apiKey = process.env["LOVABLE_API_KEY"];
        if (!url || !key) return new Response("Backend not configured", { status: 500 });
        if (!apiKey) return new Response("Assistant is not configured", { status: 500 });

        const supabase = createClient<Database>(url, key, {
          global: {
            fetch: createSupabaseFetch(key),
            headers: { Authorization: `Bearer ${token}` },
          },
          auth: { persistSession: false, autoRefreshToken: false },
        });

        const claims = await supabase.auth.getClaims(token);
        const userId = claims.data?.claims?.sub;
        if (claims.error || !userId) return new Response("Unauthorized", { status: 401 });

        const body = (await request.json()) as {
          messages?: UIMessage[];
          threadId?: string;
        };
        const messages = body.messages;
        const threadId = body.threadId;
        if (!Array.isArray(messages) || !threadId) {
          return new Response("Invalid request", { status: 400 });
        }

        const { count: sentToday } = await supabase
          .from("chat_messages")
          .select("id", { count: "exact", head: true })
          .eq("user_id", userId)
          .eq("role", "user")
          .gte("created_at", since24h());
        if (isOverLimit(sentToday ?? 0, LIMITS.assistantMessagesPerDay)) {
          return new Response(
            `Daily limit reached: ${LIMITS.assistantMessagesPerDay} messages per 24 hours.`,
            { status: 429 },
          );
        }

        const { data: thread } = await supabase
          .from("chat_threads")
          .select("id, document_id, title")
          .eq("id", threadId)
          .maybeSingle();
        if (!thread) return new Response("Conversation not found", { status: 404 });

        // ---- Workspace context -------------------------------------------
        const docQuery = supabase
          .from("documents")
          .select("id, name, doc_type, summary, status, created_at")
          .order("created_at", { ascending: false })
          .limit(24);
        if (thread.document_id) docQuery.eq("id", thread.document_id);
        const { data: docs } = await docQuery;

        const fieldQuery = supabase
          .from("extracted_fields")
          .select("document_id, category, label, value, confidence")
          .limit(thread.document_id ? 200 : 400);
        if (thread.document_id) fieldQuery.eq("document_id", thread.document_id);
        const { data: fields } = await fieldQuery;

        const nameById = new Map((docs ?? []).map((d) => [d.id, d.name]));
        const context = [
          "# Workspace context",
          "",
          "## Documents",
          ...(docs ?? []).map(
            (d) =>
              `- ${d.name} · ${d.doc_type ?? "Unclassified"} · ${d.status}${
                d.summary ? ` — ${d.summary}` : ""
              }`,
          ),
          "",
          "## Extracted data",
          ...(fields ?? []).map(
            (f) =>
              `- [${f.category}] ${f.label}: ${f.value} (source: ${
                nameById.get(f.document_id) ?? "document"
              }, confidence ${Math.round(Number(f.confidence) * 100)}%)`,
          ),
        ].join("\n");

        // ---- Persist the incoming user message ---------------------------
        const last = messages[messages.length - 1];
        if (last?.role === "user") {
          const { error } = await supabase.from("chat_messages").insert({
            thread_id: threadId,
            user_id: userId,
            role: "user",
            parts: last.parts as never,
          });
          if (error) console.error("chat_messages insert (user)", error);
          await supabase
            .from("chat_threads")
            .update({ updated_at: new Date().toISOString() })
            .eq("id", threadId);
        }

        const gateway = createLovableAiGatewayProvider(apiKey);
        const result = streamText({
          model: gateway("google/gemini-3.6-flash"),
          system: `${SYSTEM}\n\n${context}`,
          messages: await convertToModelMessages(messages),
        });

        return result.toUIMessageStreamResponse({
          originalMessages: messages,
          onFinish: async ({ responseMessage }) => {
            const { error } = await supabase.from("chat_messages").insert({
              thread_id: threadId,
              user_id: userId,
              role: "assistant",
              parts: responseMessage.parts as never,
            });
            if (error) console.error("chat_messages insert (assistant)", error);
            await supabase
              .from("chat_threads")
              .update({ updated_at: new Date().toISOString() })
              .eq("id", threadId);
          },
        });
      },
    },
  },
});
