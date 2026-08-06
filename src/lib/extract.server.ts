import { generateText, Output, NoObjectGeneratedError } from "ai";
import { z } from "zod";
import { createLovableAiGatewayProvider } from "./ai-gateway.server";

const ResultSchema = z.object({
  doc_type: z.string(),
  summary: z.string(),
  fields: z.array(
    z.object({
      category: z.string(),
      label: z.string(),
      value: z.string(),
      confidence: z.number(),
      page_number: z.number().nullable(),
      locator: z.string().nullable(),
    }),
  ),
});

const ALLOWED = [
  "income",
  "expenses",
  "taxes",
  "assets",
  "liabilities",
  "dates",
  "vendors",
  "clients",
  "payments",
];

const TEXTUAL = /^(text\/|application\/(json|csv|xml))/;

function isSpreadsheet(mime: string, name: string) {
  return (
    mime.includes("spreadsheet") ||
    mime.includes("excel") ||
    /\.(xlsx|xls|csv)$/i.test(name)
  );
}

function toBase64(bytes: Uint8Array) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

type Part =
  | { type: "text"; text: string }
  | { type: "file"; data: string; mediaType: string }
  | { type: "image"; image: string };

export async function readPlainText(
  blob: Blob,
  mime: string,
  name: string,
): Promise<string | null> {
  if (mime.startsWith("image/") || mime === "application/pdf") return null;
  try {
    const text = await blob.text();
    return text.slice(0, 200_000);
  } catch {
    return null;
  }
}

async function buildParts(
  blob: Blob,
  mime: string,
  name: string,
): Promise<Part[]> {
  const instruction = `Document file name: ${name}. Extract the financial data.`;

  if (mime.startsWith("image/")) {
    const base64 = toBase64(new Uint8Array(await blob.arrayBuffer()));
    return [
      { type: "text", text: instruction },
      { type: "image", image: `data:${mime};base64,${base64}` },
    ];
  }

  if (mime === "application/pdf") {
    const base64 = toBase64(new Uint8Array(await blob.arrayBuffer()));
    return [
      { type: "text", text: instruction },
      { type: "file", data: `data:${mime};base64,${base64}`, mediaType: mime },
    ];
  }

  if (TEXTUAL.test(mime) || isSpreadsheet(mime, name)) {
    const text = (await blob.text()).slice(0, 120_000);
    return [{ type: "text", text: `${instruction}\n\nContents:\n${text}` }];
  }

  const text = (await blob.text()).slice(0, 60_000);
  return [{ type: "text", text: `${instruction}\n\nContents:\n${text}` }];
}

const SYSTEM = `You are a financial document analyst working inside a professional accounting workspace.
Read the supplied document and return structured business data.

Rules:
- doc_type: a short human label such as "Invoice", "Bank Statement", "Receipt", "Tax Form", "Contract", "Financial Statement".
- summary: two calm, factual sentences describing what this document is and its financial substance. No marketing tone.
- fields: every meaningful data point, each assigned to exactly one category from: ${ALLOWED.join(", ")}.
  - label: short human field name (e.g. "Subtotal", "Invoice date", "Vendor name", "VAT 20%").
  - value: the value exactly as it appears, keeping currency symbols and formatting.
  - confidence: 0 to 1, how certain you are the value is correct.
  - page_number: the 1-based page the value appears on, or null when unknown.
  - locator: a short verbatim snippet (3 to 12 words) of the source text surrounding the value, exactly as written in the document, or null when unknown.
- Return between 4 and 40 fields. Do not invent values that are not present.`;

export async function analyzeDocument(params: {
  blob: Blob;
  mimeType: string;
  name: string;
  apiKey: string;
}) {
  const gateway = createLovableAiGatewayProvider(params.apiKey);
  const parts = await buildParts(params.blob, params.mimeType, params.name);

  try {
    const result = await generateText({
      model: gateway("google/gemini-3.6-flash"),
      system: SYSTEM,
      output: Output.object({ schema: ResultSchema }),
      messages: [{ role: "user", content: parts as never }],
    });

    const output = await result.output;
    return {
      doc_type: output.doc_type.slice(0, 60),
      summary: output.summary.slice(0, 800),
      fields: output.fields
        .filter((f) => f.label && f.value)
        .slice(0, 60)
        .map((f) => ({
          category: ALLOWED.includes(f.category.toLowerCase())
            ? f.category.toLowerCase()
            : "expenses",
          label: f.label.slice(0, 120),
          value: f.value.slice(0, 400),
          confidence: Math.min(1, Math.max(0, Number(f.confidence) || 0.8)),
          page_number:
            f.page_number && Number.isFinite(f.page_number)
              ? Math.max(1, Math.round(f.page_number))
              : null,
          locator: f.locator ? f.locator.slice(0, 240) : null,
        })),
    };
  } catch (error) {
    if (NoObjectGeneratedError.isInstance(error)) {
      throw new Error("This document could not be structured. Try re-uploading it.");
    }
    throw error;
  }
}
