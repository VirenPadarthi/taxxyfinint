import { isFileTooLarge } from "@/lib/limits";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import { UploadCloud, Check, AlertCircle } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card, PageHeader, Button } from "@/components/kit";
import { supabase } from "@/integrations/supabase/client";
import { processDocument } from "@/lib/extract.functions";
import { formatBytes } from "@/lib/format";
import { createThread } from "@/lib/chat";

export const Route = createFileRoute("/_authenticated/upload")({
  head: () => ({
    meta: [
      { title: "Upload — TAXXY" },
      {
        name: "description",
        content: "Add invoices, statements, receipts and tax documents to your workspace.",
      },
      { property: "og:title", content: "Upload — TAXXY" },
      {
        property: "og:description",
        content: "Add invoices, statements, receipts and tax documents to your workspace.",
      },
    ],
  }),
  component: UploadPage,
});

type Item = {
  id: string;
  name: string;
  size: number;
  progress: number;
  stage: string;
  documentId?: string;
  error?: string;
  done?: boolean;
};

const ACCEPTED = [
  "PDF",
  "CSV",
  "Excel",
  "Images",
  "Receipts",
  "Invoices",
  "Tax Documents",
  "Contracts",
  "Financial Statements",
];

export default function UploadPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const analyze = useServerFn(processDocument);

  const patch = useCallback((id: string, next: Partial<Item>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...next } : it)));
  }, []);

  const handleFiles = useCallback(
    async (files: File[]) => {
      const { data: userData } = await supabase.auth.getUser();
      const user = userData.user;
      if (!user) return;

      const { data: spaces } = await supabase
        .from("workspaces")
        .select("id")
        .order("created_at", { ascending: true })
        .limit(1);
      const workspaceId = spaces?.[0]?.id ?? null;

      for (const file of files) {
        const localId = crypto.randomUUID();
        setItems((prev) => [
          { id: localId, name: file.name, size: file.size, progress: 6, stage: "Uploading" },
          ...prev,
        ]);

        if (isFileTooLarge(file.size)) {
          setItems((prev) => [
            {
              id: localId,
              name: file.name,
              size: file.size,
              progress: 100,
              stage: "Needs attention",
              error: "File is larger than 15 MB",
              done: true,
            },
            ...prev.filter((it) => it.id !== localId),
          ]);
          continue;
        }

        const path = `${user.id}/${crypto.randomUUID()}-${file.name.replace(/[^\w.\-]/g, "_")}`;

        const timer = setInterval(() => {
          setItems((prev) =>
            prev.map((it) =>
              it.id === localId && !it.done && it.progress < 92
                ? { ...it, progress: it.progress + Math.max(0.6, (94 - it.progress) * 0.06) }
                : it,
            ),
          );
        }, 180);

        const upload = await supabase.storage
          .from("documents")
          .upload(path, file, { contentType: file.type || "application/octet-stream" });

        if (upload.error) {
          clearInterval(timer);
          patch(localId, { error: "Upload failed", stage: "Needs attention", done: true });
          continue;
        }

        patch(localId, { stage: "Analyzing", progress: 42 });

        const { data: inserted, error: insertError } = await supabase
          .from("documents")
          .insert({
            user_id: user.id,
            workspace_id: workspaceId,
            name: file.name,
            mime_type: file.type || "application/octet-stream",
            size_bytes: file.size,
            storage_path: path,
            status: "analyzing",
          })
          .select("id")
          .single();

        if (insertError || !inserted) {
          clearInterval(timer);
          patch(localId, { error: "Could not save", stage: "Needs attention", done: true });
          continue;
        }

        patch(localId, { documentId: inserted.id, stage: "Structuring" });

        try {
          const result = await analyze({ data: { documentId: inserted.id } });
          clearInterval(timer);
          if (result.ok) {
            patch(localId, { progress: 100, stage: "Ready", done: true });
          } else {
            patch(localId, {
              progress: 100,
              stage: "Needs attention",
              error: result.message,
              done: true,
            });
          }
        } catch {
          clearInterval(timer);
          patch(localId, {
            progress: 100,
            stage: "Needs attention",
            error: "Processing could not be completed",
            done: true,
          });
        }

        queryClient.invalidateQueries();
      }
    },
    [analyze, patch, queryClient],
  );

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Intake"
        title="Upload"
        description="Drop financial documents here. They are read, organized and structured on arrival."
      />

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void handleFiles(Array.from(e.dataTransfer.files));
        }}
        onClick={() => inputRef.current?.click()}
        className={[
          "surface flex cursor-pointer flex-col items-center justify-center rounded-[28px] border-dashed px-6 py-20 text-center transition-all duration-500 [transition-timing-function:var(--ease-quiet)]",
          dragging
            ? "scale-[1.005] border-foreground/30 shadow-[var(--shadow-lift)]"
            : "hover:shadow-[var(--shadow-lift)]",
        ].join(" ")}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <UploadCloud className="h-7 w-7 text-muted-foreground" strokeWidth={1.4} />
        <p className="mt-5 text-lg tracking-[-0.01em]">Drop documents to begin</p>
        <p className="mt-2 text-sm text-muted-foreground">
          or <span className="text-foreground underline underline-offset-4">browse files</span>
        </p>
        <div className="mt-8 flex max-w-xl flex-wrap justify-center gap-1.5">
          {ACCEPTED.map((label) => (
            <span
              key={label}
              className="rounded-full border border-border px-2.5 py-1 text-[0.6875rem] text-muted-foreground"
            >
              {label}
            </span>
          ))}
        </div>
      </div>

      {items.length > 0 && (
        <div className="space-y-3">
          {items.map((item) => (
            <Card key={item.id} className="p-5">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="truncate text-sm">{item.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {formatBytes(item.size)} · {item.error ?? item.stage}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  {item.done && !item.error && (
                    <Check className="h-4 w-4 text-muted-foreground" strokeWidth={1.8} />
                  )}
                  {item.error && (
                    <AlertCircle className="h-4 w-4 text-destructive" strokeWidth={1.8} />
                  )}
                  {item.documentId && item.done && !item.error && (
                    <Button
                      size="sm"
                      variant="quiet"
                      onClick={async () => {
                        const threadId = await createThread({
                          title: `About ${item.name}`,
                          documentId: item.documentId as string,
                        });
                        await queryClient.invalidateQueries({ queryKey: ["chat_threads"] });
                        navigate({
                          to: "/assistant/$threadId",
                          params: { threadId },
                        });
                      }}
                    >
                      Ask about it
                    </Button>
                  )}
                  {item.documentId && item.done && !item.error && (
                    <Button
                      size="sm"
                      variant="quiet"
                      onClick={() =>
                        navigate({
                          to: "/documents/$documentId",
                          params: { documentId: item.documentId as string },
                        })
                      }
                    >
                      View
                    </Button>
                  )}
                </div>
              </div>
              <div className="mt-4 h-[3px] w-full overflow-hidden rounded-full bg-border">
                <div
                  className="h-full rounded-full bg-foreground/70 transition-[width] duration-500 [transition-timing-function:var(--ease-quiet)]"
                  style={{ width: `${Math.min(100, item.progress)}%` }}
                />
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
