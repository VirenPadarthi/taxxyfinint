import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { emailDocumentReport } from "@/lib/extract.functions";
import { useProfile } from "@/lib/data";

export function EmailReportButton({ documentId }: { documentId: string }) {
  const send = useServerFn(emailDocumentReport);
  const profile = useProfile();
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [msg, setMsg] = useState("");

  if (profile.data && !profile.data.email_reports_enabled) {
    return (
      <Link to="/settings" className="rounded-full border border-border px-3 py-1.5 text-xs transition-colors hover:bg-accent/60">
        Enable email reports
      </Link>
    );
  }

  async function go() {
    setState("sending");
    try {
      const r = await send({ data: { documentId } });
      if (r.ok) setState("sent");
      else {
        setState("error");
        setMsg(r.message);
      }
    } catch (e) {
      setState("error");
      setMsg(e instanceof Error ? e.message : "Could not send");
    }
    setTimeout(() => setState("idle"), 4000);
  }

  return (
    <button
      onClick={go}
      disabled={state === "sending"}
      title={state === "error" ? msg : undefined}
      className="lift rounded-full border border-border px-3 py-1.5 text-xs transition-colors hover:bg-accent/60 disabled:opacity-60"
    >
      {state === "sending"
        ? "Preparing email…"
        : state === "sent"
          ? `Sent to ${profile.data?.email ?? "your inbox"}`
          : state === "error"
            ? msg
            : "Email me this report"}
    </button>
  );
}
