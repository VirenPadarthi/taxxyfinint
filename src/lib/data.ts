import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";

export type DocumentRow = {
  id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  storage_path: string;
  status: string;
  doc_type: string | null;
  summary: string | null;
  error_message: string | null;
  confidence: number | null;
  workspace_id: string | null;
  text_content: string | null;
  page_count: number | null;
  created_at: string;
};

export type FieldRow = {
  id: string;
  document_id: string;
  category: string;
  label: string;
  value: string;
  confidence: number;
  page_number: number | null;
  locator: string | null;
};

export type WorkspaceRow = {
  id: string;
  name: string;
  color: string;
  created_at: string;
};

export type ActivityRow = {
  id: string;
  kind: string;
  title: string;
  detail: string | null;
  document_id: string | null;
  workspace_id: string | null;
  created_at: string;
};

export type MemberRow = {
  id: string;
  workspace_id: string;
  email: string;
  name: string | null;
  role: string;
  created_at: string;
};

export type ReportRow = {
  id: string;
  title: string;
  format: string;
  summary: string | null;
  content: string | null;
  row_count: number;
  document_id: string | null;
  workspace_id: string | null;
  created_at: string;
};

export function useDocuments() {
  return useQuery({
    queryKey: ["documents"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("documents")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as DocumentRow[];
    },
  });
}

export function useDocument(id: string) {
  return useQuery({
    queryKey: ["document", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("documents")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) throw error;
      return data as DocumentRow | null;
    },
  });
}

export function useFields(documentId?: string) {
  return useQuery({
    queryKey: ["fields", documentId ?? "all"],
    queryFn: async () => {
      let query = supabase.from("extracted_fields").select("*");
      if (documentId) query = query.eq("document_id", documentId);
      const { data, error } = await query.order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as FieldRow[];
    },
  });
}

export function useWorkspaces() {
  return useQuery({
    queryKey: ["workspaces"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("workspaces")
        .select("*")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as WorkspaceRow[];
    },
  });
}

export function useActivity(limit = 50) {
  return useQuery({
    queryKey: ["activity", limit],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activity")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data ?? []) as ActivityRow[];
    },
  });
}

export function useReports() {
  return useQuery({
    queryKey: ["reports"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("reports")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as ReportRow[];
    },
  });
}

export function useProfile() {
  return useQuery({
    queryKey: ["profile"],
    queryFn: async () => {
      const { data: userData } = await supabase.auth.getUser();
      const user = userData.user;
      if (!user) return null;
      const { data } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", user.id)
        .maybeSingle();
      return {
        id: user.id,
        email: user.email ?? "",
        display_name: (data?.display_name as string | null) ?? null,
        avatar_url: (data?.avatar_url as string | null) ?? null,
        company_name: (data?.company_name as string | null) ?? null,
        email_reports_enabled: Boolean(data?.email_reports_enabled),
        email_after_extraction: data?.email_after_extraction !== false,
      };
    },
  });
}

export function useMembers() {
  return useQuery({
    queryKey: ["workspace_members"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("workspace_members")
        .select("*")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as MemberRow[];
    },
  });
}
