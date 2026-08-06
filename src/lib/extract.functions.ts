import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const Input = z.object({ documentId: z.string().uuid() });

export const processDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => Input.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { analyzeDocument } = await import("./extract.server");

    const { data: doc, error: docError } = await supabase
      .from("documents")
      .select("*")
      .eq("id", data.documentId)
      .maybeSingle();

    if (docError || !doc) throw new Error("Document not found");

    const apiKey = process.env["LOVABLE_API_KEY"];
    if (!apiKey) throw new Error("Analysis is not configured");

    await supabase
      .from("documents")
      .update({ status: "analyzing", error_message: null })
      .eq("id", doc.id);

    try {
      const download = await supabase.storage
        .from("documents")
        .download(doc.storage_path as string);
      if (download.error || !download.data) throw new Error("Could not read the file");

      const result = await analyzeDocument({
        blob: download.data,
        mimeType: doc.mime_type as string,
        name: doc.name as string,
        apiKey,
      });

      await supabase.from("documents").update({ status: "structuring" }).eq("id", doc.id);
      await supabase.from("extracted_fields").delete().eq("document_id", doc.id);

      if (result.fields.length) {
        const { error: insertError } = await supabase.from("extracted_fields").insert(
          result.fields.map((f) => ({
            user_id: userId,
            document_id: doc.id as string,
            category: f.category,
            label: f.label,
            value: f.value,
            confidence: f.confidence,
          })),
        );
        if (insertError) throw insertError;
      }

      const average =
        result.fields.reduce((sum, f) => sum + f.confidence, 0) /
        Math.max(1, result.fields.length);

      await supabase
        .from("documents")
        .update({
          status: "ready",
          doc_type: result.doc_type,
          summary: result.summary,
          confidence: Number(average.toFixed(4)),
        })
        .eq("id", doc.id);

      await supabase.from("activity").insert({
        user_id: userId,
        document_id: doc.id as string,
        workspace_id: doc.workspace_id as string | null,
        kind: "structured",
        title: `${doc.name} structured`,
        detail: `${result.fields.length} fields organized from ${result.doc_type.toLowerCase()}`,
      });

      return { ok: true as const, fields: result.fields.length };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Processing could not be completed";
      await supabase
        .from("documents")
        .update({ status: "failed", error_message: message })
        .eq("id", doc.id);
      return { ok: false as const, message };
    }
  });
