import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const Input = z.object({ documentId: z.string().uuid() });

export const processDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => Input.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { analyzeDocument, readPlainText } = await import("./extract.server");

    const { data: doc, error: docError } = await supabase
      .from("documents")
      .select("*")
      .eq("id", data.documentId)
      .maybeSingle();

    if (docError || !doc) throw new Error("Document not found");

    const apiKey = process.env["LOVABLE_API_KEY"];
    if (!apiKey) throw new Error("Analysis is not configured");

    const { LIMITS, since24h, isOverLimit } = await import("./limits");
    const { count: runsToday } = await supabase
      .from("activity")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("kind", "run_started")
      .gte("created_at", since24h());
    if (isOverLimit(runsToday ?? 0, LIMITS.documentsPerDay)) {
      const message = `Daily limit reached: ${LIMITS.documentsPerDay} documents per 24 hours. Please try again tomorrow.`;
      await supabase.from("documents").update({ status: "failed", error_message: message }).eq("id", doc.id);
      return { ok: false as const, message };
    }

    const { count: previousCount } = await supabase
      .from("extracted_fields")
      .select("id", { count: "exact", head: true })
      .eq("document_id", doc.id);

    const startedAt = Date.now();

    await supabase
      .from("documents")
      .update({ status: "analyzing", error_message: null })
      .eq("id", doc.id);

    await supabase.from("activity").insert({
      user_id: userId,
      document_id: doc.id as string,
      workspace_id: doc.workspace_id as string | null,
      kind: "run_started",
      title: `Extraction run started — ${doc.name}`,
      detail: previousCount
        ? `Re-running over ${previousCount} existing fields`
        : "First run for this document",
    });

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

      const plainText = await readPlainText(
        download.data,
        doc.mime_type as string,
        doc.name as string,
      );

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
            page_number: f.page_number,
            locator: f.locator,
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
          text_content: plainText,
          page_count:
            result.fields.reduce((max, f) => Math.max(max, f.page_number ?? 0), 0) || null,
        })
        .eq("id", doc.id);

      await supabase.from("activity").insert({
        user_id: userId,
        document_id: doc.id as string,
        workspace_id: doc.workspace_id as string | null,
        kind: "structured",
        title: `${doc.name} structured`,
        detail: `${result.fields.length} fields organized from ${result.doc_type.toLowerCase()} in ${(
          (Date.now() - startedAt) /
          1000
        ).toFixed(1)}s`,
      });

      const delta = result.fields.length - (previousCount ?? 0);
      if (previousCount && delta !== 0) {
        await supabase.from("activity").insert({
          user_id: userId,
          document_id: doc.id as string,
          workspace_id: doc.workspace_id as string | null,
          kind: "output_changed",
          title: `Output changed — ${doc.name}`,
          detail: `${delta > 0 ? "+" : ""}${delta} fields compared with the previous run`,
        });
      }

      const { data: prefs } = await supabase
        .from("profiles")
        .select("email_reports_enabled, email_after_extraction")
        .eq("id", userId)
        .maybeSingle();
      let emailed = false;
      if (prefs?.email_reports_enabled && prefs.email_after_extraction) {
        try {
          const { sendDocumentEmail } = await import("./email-report.server");
          const err = await sendDocumentEmail({
            supabase,
            userId,
            email: (context.claims as { email?: string }).email ?? "",
            documentId: doc.id as string,
          });
          emailed = !err;
          if (err) console.error("Auto email failed:", err);
        } catch (e) {
          console.error("Auto email failed:", e);
        }
      }

      return { ok: true as const, fields: result.fields.length, emailed };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Processing could not be completed";
      await supabase
        .from("documents")
        .update({ status: "failed", error_message: message })
        .eq("id", doc.id);
      await supabase.from("activity").insert({
        user_id: userId,
        document_id: doc.id as string,
        workspace_id: doc.workspace_id as string | null,
        kind: "run_failed",
        title: `Extraction run failed — ${doc.name}`,
        detail: message,
      });
      return { ok: false as const, message };
    }
  });

export const emailDocumentReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => Input.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: prefs } = await supabase
      .from("profiles")
      .select("email_reports_enabled")
      .eq("id", userId)
      .maybeSingle();
    if (!prefs?.email_reports_enabled) {
      return { ok: false as const, message: "Turn on email reports in Settings first" };
    }
    const { sendDocumentEmail } = await import("./email-report.server");
    const err = await sendDocumentEmail({
      supabase,
      userId,
      email: (context.claims as { email?: string }).email ?? "",
      documentId: data.documentId,
    });
    return err ? { ok: false as const, message: err } : { ok: true as const };
  });
