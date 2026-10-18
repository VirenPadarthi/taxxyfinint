import type { SupabaseClient } from "@supabase/supabase-js";

const GATEWAY_URL = "https://connector-gateway.lovable.dev/google_mail/gmail/v1";

type Field = { category: string; label: string; value: string; confidence: number };

const b64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
};
const b64s = (s: string) => b64(new TextEncoder().encode(s));
const header = (v: string) => (/^[\x00-\x7F]*$/.test(v) ? v : `=?UTF-8?B?${b64s(v)}?=`);
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const wrap76 = (s: string) => s.replace(/.{1,76}/g, "$&\r\n");

async function buildDeck(input: {
  docName: string;
  docType: string;
  summary: string;
  company: string;
  workspace: string;
  fields: Field[];
}): Promise<Uint8Array> {
  const { default: PptxGenJS } = await import("pptxgenjs");
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  const ink = "1E2A36";
  const muted = "6B7480";

  const title = pptx.addSlide();
  title.background = { color: "F6F3EE" };
  title.addText("TAXXY", { x: 0.6, y: 0.5, fontSize: 12, color: muted, bold: true, charSpacing: 4 });
  title.addText(input.docName, { x: 0.6, y: 2.4, w: 12, fontSize: 36, color: ink, bold: true });
  title.addText(`${input.docType} · ${input.company} · ${input.workspace}`, {
    x: 0.6, y: 3.5, w: 12, fontSize: 16, color: muted,
  });

  const sum = pptx.addSlide();
  sum.addText("Summary", { x: 0.6, y: 0.5, fontSize: 26, color: ink, bold: true });
  sum.addText(input.summary || "No summary available.", {
    x: 0.6, y: 1.4, w: 12, h: 5, fontSize: 16, color: ink, valign: "top",
  });

  const groups = new Map<string, Field[]>();
  for (const f of input.fields) {
    const list = groups.get(f.category) ?? [];
    list.push(f);
    groups.set(f.category, list);
  }
  for (const [cat, list] of groups) {
    for (let i = 0; i < list.length; i += 12) {
      const s = pptx.addSlide();
      s.addText(cat.charAt(0).toUpperCase() + cat.slice(1), {
        x: 0.6, y: 0.5, fontSize: 26, color: ink, bold: true,
      });
      const rows = [
        [
          { text: "Field", options: { bold: true, color: muted } },
          { text: "Value", options: { bold: true, color: muted } },
          { text: "Confidence", options: { bold: true, color: muted } },
        ],
        ...list.slice(i, i + 12).map((f) => [
          { text: f.label },
          { text: f.value },
          { text: `${Math.round(f.confidence * 100)}%` },
        ]),
      ];
      s.addTable(rows, {
        x: 0.6, y: 1.3, w: 12, colW: [4, 6, 2], fontSize: 12, color: ink,
        border: { type: "solid", pt: 0.5, color: "DDD8D0" },
      });
    }
  }

  const out = (await pptx.write({ outputType: "uint8array" })) as Uint8Array;
  return out;
}

function buildHtml(i: {
  name: string;
  company: string;
  workspace: string;
  docName: string;
  docType: string;
  summary: string;
  fields: Field[];
}) {
  const rows = i.fields
    .map(
      (f) =>
        `<tr><td style="padding:8px 12px;border-bottom:1px solid #eee;color:#6b7480;text-transform:capitalize">${esc(f.category)}</td><td style="padding:8px 12px;border-bottom:1px solid #eee">${esc(f.label)}</td><td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:600">${esc(f.value)}</td><td style="padding:8px 12px;border-bottom:1px solid #eee;color:#6b7480">${Math.round(f.confidence * 100)}%</td></tr>`,
    )
    .join("");
  return `<!doctype html><html><body style="margin:0;background:#f6f3ee;font-family:-apple-system,Inter,Helvetica,Arial,sans-serif;color:#1e2a36">
<div style="max-width:680px;margin:0 auto;padding:40px 24px">
<p style="letter-spacing:.2em;font-size:11px;color:#6b7480;margin:0">TAXXY</p>
<h1 style="font-size:26px;margin:16px 0 4px">${esc(i.docName)}</h1>
<p style="color:#6b7480;margin:0 0 24px">${esc(i.docType)} · ${esc(i.workspace)}</p>
<div style="background:#fff;border-radius:16px;padding:24px;margin-bottom:20px">
<p style="font-size:12px;color:#6b7480;margin:0 0 8px">Company</p>
<p style="margin:0">${esc(i.company)}<br/><span style="color:#6b7480">Prepared for ${esc(i.name)}</span></p></div>
<div style="background:#fff;border-radius:16px;padding:24px;margin-bottom:20px">
<p style="font-size:12px;color:#6b7480;margin:0 0 8px">Summary</p><p style="margin:0;line-height:1.6">${esc(i.summary || "No summary available.")}</p></div>
<div style="background:#fff;border-radius:16px;padding:8px 12px">
<table style="width:100%;border-collapse:collapse;font-size:13px">${rows || '<tr><td style="padding:12px">No fields were found.</td></tr>'}</table></div>
<p style="font-size:12px;color:#6b7480;margin-top:24px">The full presentation is attached. You can turn these emails off any time in TAXXY Settings.</p>
</div></body></html>`;
}

/** Sends the document report to the signed-in user's own email. Returns null on success or an error message. */
export async function sendDocumentEmail(opts: {
  supabase: SupabaseClient;
  userId: string;
  email: string;
  documentId: string;
}): Promise<string | null> {
  const lovableKey = process.env["LOVABLE_API_KEY"];
  const gmailKey = process.env["GOOGLE_MAIL_API_KEY"];
  if (!lovableKey || !gmailKey) return "Email delivery is not configured";
  if (!opts.email) return "Your account has no email address";

  const { supabase } = opts;
  const { data: doc } = await supabase
    .from("documents")
    .select("id, name, doc_type, summary, workspace_id")
    .eq("id", opts.documentId)
    .maybeSingle();
  if (!doc) return "Document not found";

  const [{ data: fields }, { data: profile }, ws] = await Promise.all([
    supabase
      .from("extracted_fields")
      .select("category, label, value, confidence")
      .eq("document_id", doc.id)
      .order("category"),
    supabase.from("profiles").select("display_name, company_name").eq("id", opts.userId).maybeSingle(),
    doc.workspace_id
      ? supabase.from("workspaces").select("name").eq("id", doc.workspace_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const list = ((fields ?? []) as Field[]).map((f) => ({ ...f, confidence: Number(f.confidence) }));
  const info = {
    name: (profile?.display_name as string | null) ?? opts.email,
    company: (profile?.company_name as string | null) || "Not provided",
    workspace: ((ws.data as { name?: string } | null)?.name as string) ?? "Personal",
    docName: doc.name as string,
    docType: (doc.doc_type as string | null) ?? "Document",
    summary: (doc.summary as string | null) ?? "",
    fields: list,
  };

  const deck = await buildDeck(info);
  const boundary = `taxxy_${crypto.randomUUID()}`;
  const fileName = `${info.docName.replace(/\.[^.]+$/, "").replace(/[^\w\- ]+/g, "")} - TAXXY.pptx`;
  const mime = [
    `To: ${opts.email}`,
    `Subject: ${header(`Your TAXXY report — ${info.docName}`)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64s(buildHtml(info))),
    `--${boundary}`,
    `Content-Type: application/vnd.openxmlformats-officedocument.presentationml.presentation; name="${fileName}"`,
    `Content-Disposition: attachment; filename="${fileName}"`,
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64(deck)),
    `--${boundary}--`,
    "",
  ].join("\r\n");
  const raw = b64s(mime).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  const res = await fetch(`${GATEWAY_URL}/users/me/messages/send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${lovableKey}`,
      "X-Connection-Api-Key": gmailKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ raw }),
  });
  if (!res.ok) {
    const body = await res.text();
    console.error(`Gmail send failed [${res.status}]: ${body}`);
    return `Email could not be sent (${res.status})`;
  }

  await supabase.from("activity").insert({
    user_id: opts.userId,
    document_id: doc.id as string,
    workspace_id: doc.workspace_id as string | null,
    kind: "report_generated",
    title: `Report emailed — ${info.docName}`,
    detail: `Sent to ${opts.email} with presentation attached`,
  });
  return null;
}
