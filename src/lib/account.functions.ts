import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const deleteMyAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;

    const { data: docs } = await supabase
      .from("documents")
      .select("storage_path")
      .eq("user_id", userId);
    const paths = (docs ?? []).map((d) => d.storage_path as string).filter(Boolean);
    if (paths.length) await supabase.storage.from("documents").remove(paths);

    for (const table of [
      "chat_messages",
      "chat_threads",
      "extracted_fields",
      "reports",
      "activity",
      "documents",
      "workspace_members",
      "workspaces",
    ] as const) {
      const col = table === "workspace_members" ? "owner_id" : "user_id";
      const { error } = await supabase.from(table).delete().eq(col as never, userId);
      if (error) console.error(`delete ${table}`, error.message);
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (error) return { ok: false as const, message: "Could not delete the account" };
    return { ok: true as const };
  });
