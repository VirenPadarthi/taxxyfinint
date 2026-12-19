// Synthetic sample catalog. All names and figures are invented. Precomputed
// results are shown only for these samples, and always labelled "precomputed".
// Source references use "#n" (segment n of this document); they are rewritten
// to the document's session prefix (A1, B3, ...) when loaded.

import type { PrecomputedAnalysis, SampleCatalog, SampleFile } from "./types.ts";
import { SAMPLE_BYTES } from "./samples-data.ts";

function bytesOf(name: string): Uint8Array {
  const b64 = SAMPLE_BYTES[name];
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type Def = Omit<SampleFile, "load">;

const doc = (category: string, label: string, value: string, ref: string, quote: string, confidence = 0.97) => ({
  category,
  label,
  value,
  origin: "document" as const,
  confidence,
  source_ref: ref,
  quote,
  formula: null,
  note: null,
});
const calc = (category: string, label: string, value: string, op: "sum" | "difference" | "product" | "ratio", inputs: string[], note: string | null = null) => ({
  category,
  label,
  value,
  origin: "calculated" as const,
  confidence: 0.9,
  source_ref: null,
  quote: null,
  formula: { op, inputs },
  note,
});
const interp = (category: string, label: string, value: string, note: string, ref: string | null = null) => ({
  category,
  label,
  value,
  origin: "interpretation" as const,
  confidence: 0.6,
  source_ref: ref,
  quote: null,
  formula: null,
  note,
});

const invoice: PrecomputedAnalysis & { transcription: [] } = {
  doc_type: "Invoice",
  summary:
    "A synthetic invoice from Northwind Design Studio LLC to Harbor Cafe Co. for design work and printed proofs. It totals $3,344.93 including 8.25% sales tax, due November 2, 2026.",
  fields: [
    doc("parties", "Vendor", "Northwind Design Studio LLC", "#1", "Northwind Design Studio LLC"),
    doc("parties", "Bill to", "Harbor Cafe Co.", "#1", "Bill to: Harbor Cafe Co."),
    doc("other", "Invoice number", "INV-2026-0142", "#1", "Invoice number: INV-2026-0142"),
    doc("dates", "Invoice date", "October 3, 2026", "#1", "Invoice date: October 3, 2026"),
    doc("dates", "Payment due", "November 2, 2026", "#1", "Payment due: November 2, 2026"),
    doc("expenses", "Brand identity refresh", "$2,400.00", "#1", "Brand identity refresh 1 $2,400.00 $2,400.00"),
    doc("expenses", "Menu layout design (4 pages)", "$600.00", "#1", "Menu layout design (4 pages) 4 $150.00 $600.00"),
    doc("expenses", "Printed menu proofs", "$90.00", "#1", "Printed menu proofs 2 $45.00 $90.00"),
    doc("totals", "Subtotal", "$3,090.00", "#2", "Subtotal: $3,090.00"),
    doc("taxes", "Sales tax (8.25%)", "$254.93", "#2", "Sales tax (8.25%): $254.93"),
    doc("totals", "Total due", "$3,344.93", "#2", "Total due: $3,344.93"),
    doc("payments", "Late payment terms", "1.5% per month", "#2", "Late payments accrue 1.5% per month."),
    calc("totals", "Line items add up to", "$3,090.00", "sum", ["$2,400.00", "$600.00", "$90.00"], "Matches the printed subtotal."),
    calc("totals", "Subtotal + tax", "$3,344.93", "sum", ["$3,090.00", "$254.93"], "Matches the printed total."),
    calc("taxes", "Effective tax rate", "8.25%", "ratio", ["$254.93", "$3,090.00"]),
    interp("expenses", "Nature of spend", "Design services (likely a business expense for the buyer)", "Classification by the model. Whether it is deductible depends on facts not in the document."),
  ],
  not_found: [
    { item: "Vendor tax ID", reason: "No taxpayer, VAT or EIN number is printed on the invoice." },
    { item: "Payment received", reason: "The invoice does not show whether it has been paid." },
  ],
  transcription: [],
};

const pnl: PrecomputedAnalysis & { transcription: [] } = {
  doc_type: "Profit and loss (quarterly)",
  summary:
    "A synthetic Q3 2026 profit-and-loss workbook for Harbor Cafe Co. with summary, monthly income and monthly expense sheets. The Expenses sheet adds up to $3,100.00 more than the Summary's total expenses.",
  fields: [
    doc("dates", "Period start", "2026-07-01", "#1", "A3=Period start | B3=2026-07-01"),
    doc("dates", "Period end", "2026-09-30", "#1", "A4=Period end | B4=2026-09-30"),
    doc("income", "Total revenue (Summary)", "128450.75", "#1", "A5=Total revenue | B5=128450.75"),
    doc("expenses", "Total expenses (Summary)", "103220.4", "#1", "A6=Total expenses | B6=103220.4"),
    doc("income", "Net income (Summary)", "25230.35", "#1", "A7=Net income | B7=25230.35"),
    doc("income", "July 2026 revenue", "42160.2", "#2", "A2=July 2026 | B2=24110.2 | C2=13250 | D2=4800 | E2=42160.2"),
    doc("income", "August 2026 revenue", "42510.55", "#2", "A3=August 2026 | B3=25890.55 | C3=14020 | D3=2600 | E3=42510.55"),
    doc("income", "September 2026 revenue", "43780", "#2", "A4=September 2026 | B4=23400 | C4=12880 | D4=7500 | E4=43780"),
    doc("expenses", "Rent (monthly)", "6500", "#3", "A2=Rent | B2=6500 | C2=6500 | D2=6500"),
    doc("expenses", "Payroll (July)", "18200", "#3", "A3=Payroll | B3=18200"),
    calc("income", "Monthly revenue adds up to", "128450.75", "sum", ["42160.2", "42510.55", "43780"], "Matches Summary total revenue."),
    calc("income", "Revenue − expenses (Summary)", "25230.35", "difference", ["128450.75", "103220.4"], "Matches Summary net income."),
    calc(
      "expenses",
      "Expenses sheet adds up to",
      "106320.40",
      "sum",
      ["6500", "6500", "6500", "18200", "18950", "18400", "8120.1", "8640.35", "8010.95", "1210", "1305", "1190", "905", "962", "927"],
      "Does not match the Summary's total expenses.",
    ),
    calc("totals", "Difference: Expenses sheet vs Summary", "3100.00", "difference", ["106320.40", "103220.4"], "Worth checking which figure is correct."),
    calc("income", "Net margin (Summary)", "19.64%", "ratio", ["25230.35", "128450.75"]),
  ],
  not_found: [
    { item: "Income tax", reason: "No tax expense or tax payable line appears in any sheet." },
    { item: "Depreciation", reason: "No depreciation or equipment line is listed." },
  ],
  transcription: [],
};

const statement: PrecomputedAnalysis & { transcription: [] } = {
  doc_type: "Bank statement (CSV export)",
  summary:
    "A synthetic October 2026 checking-account export with nine rows from an opening balance of 8450.12 to a closing balance of 8966.11. It contains one payroll deposit, rent, utilities, card payments and a transfer to savings.",
  fields: [
    doc("assets", "Opening balance", "8450.12", "#1", "Date=2026-10-01 | Description=Opening balance | Amount= | Balance=8450.12"),
    doc("assets", "Closing balance", "8966.11", "#1", "Date=2026-10-31 | Description=Closing balance | Amount= | Balance=8966.11"),
    doc("income", "Payroll deposit", "3120.00", "#1", "Description=Payroll deposit - Example Employer Inc | Amount=3120.00"),
    doc("income", "Interest paid", "1.84", "#1", "Description=Interest paid | Amount=1.84"),
    doc("expenses", "Rent", "-1850.00", "#1", "Description=Rent - Lakeview Apartments | Amount=-1850.00"),
    doc("expenses", "Utilities", "-142.77", "#1", "Description=Utility - City Power & Water | Amount=-142.77"),
    doc("expenses", "Card payment – Corner Market", "-64.18", "#1", "Description=Card payment - Corner Market | Amount=-64.18"),
    doc("expenses", "Card payment – Fuel Stop", "-48.90", "#1", "Description=Card payment - Fuel Stop | Amount=-48.90"),
    doc("payments", "Transfer to savings", "-500.00", "#1", "Description=Transfer to savings, ref 7731 | Amount=-500.00"),
    calc("totals", "Net change in balance", "515.99", "difference", ["8966.11", "8450.12"]),
    calc("totals", "Sum of listed transactions", "515.99", "sum", ["3120.00", "1.84", "-64.18", "-1850.00", "-142.77", "-500.00", "-48.90"], "Matches the change in balance."),
    interp("expenses", "Largest outflow", "Rent (−1850.00)", "Ranking by the model.", "#1"),
  ],
  not_found: [
    { item: "Account holder and number", reason: "This export does not include account identifiers." },
    { item: "Fees", reason: "No bank fee rows appear in the period." },
  ],
  transcription: [],
};

const RECEIPT_TEXT = [
  "SYNTHETIC SAMPLE",
  "CORNER MARKET",
  "12 Example St",
  "2026-10-02 14:31",
  "Coffee beans 1kg 18.50",
  "Oat milk x2 7.98",
  "Sourdough loaf 6.25",
  "Cleaning supplies 27.80",
  "SUBTOTAL 60.53",
  "TAX 3.65",
  "TOTAL 64.18",
  "VISA ****0000",
  "Thank you!",
].join("\n");

const receipt: PrecomputedAnalysis & { transcription: { label: string; text: string }[] } = {
  doc_type: "Receipt",
  summary: "A synthetic photographed receipt from Corner Market dated 2026-10-02 for four items. The total is 64.18 including 3.65 tax, paid by card.",
  fields: [
    doc("parties", "Merchant", "CORNER MARKET", "#1", "CORNER MARKET", 0.93),
    doc("dates", "Date and time", "2026-10-02 14:31", "#1", "2026-10-02 14:31", 0.92),
    doc("expenses", "Coffee beans 1kg", "18.50", "#1", "Coffee beans 1kg 18.50", 0.9),
    doc("expenses", "Oat milk x2", "7.98", "#1", "Oat milk x2 7.98", 0.9),
    doc("expenses", "Sourdough loaf", "6.25", "#1", "Sourdough loaf 6.25", 0.9),
    doc("expenses", "Cleaning supplies", "27.80", "#1", "Cleaning supplies 27.80", 0.9),
    doc("totals", "Subtotal", "60.53", "#1", "SUBTOTAL 60.53", 0.92),
    doc("taxes", "Tax", "3.65", "#1", "TAX 3.65", 0.92),
    doc("totals", "Total", "64.18", "#1", "TOTAL 64.18", 0.93),
    calc("totals", "Items add up to", "60.53", "sum", ["18.50", "7.98", "6.25", "27.80"], "Matches the printed subtotal."),
    calc("totals", "Subtotal + tax", "64.18", "sum", ["60.53", "3.65"], "Matches the printed total."),
  ],
  not_found: [{ item: "Tax rate", reason: "The receipt prints the tax amount but not the rate." }],
  transcription: [{ label: "Page 1", text: RECEIPT_TEXT }],
};

const DEFS: (Def & { file: string })[] = [
  {
    id: "invoice-pdf",
    file: "northwind-invoice.pdf",
    name: "northwind-invoice.pdf",
    mime: "application/pdf",
    description: "Two-page text PDF invoice (synthetic).",
    precomputed: invoice,
    suggestedQuestions: [
      {
        question: "What is the total due and when is it due?",
        answer: "The invoice total is **$3,344.93**, due **November 2, 2026** [#2] [#1]. That is the $3,090.00 subtotal plus $254.93 sales tax (calculated: 3,090.00 + 254.93 = 3,344.93) [#2].",
        citations: ["#2", "#1"],
      },
      {
        question: "Is the sales tax calculated correctly?",
        answer: "The invoice charges $254.93 on a $3,090.00 subtotal [#2]. 254.93 ÷ 3,090.00 = 8.25% (calculated), which matches the stated 8.25% rate [#2]. Whether 8.25% is the right rate for this sale is not something the document can confirm.",
        citations: ["#2"],
      },
    ],
  },
  {
    id: "pnl-xlsx",
    file: "harbor-cafe-pnl-q3.xlsx",
    name: "harbor-cafe-pnl-q3.xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    description: "Three-sheet Q3 profit-and-loss workbook with a deliberate inconsistency (synthetic).",
    precomputed: pnl,
    suggestedQuestions: [
      {
        question: "Do the sheets agree with each other?",
        answer: "Revenue agrees: the three monthly totals on the Income sheet add up to 128,450.75 (calculated), the same as the Summary [#2] [#1]. Expenses do not: the Expenses sheet lines add up to 106,320.40 (calculated) [#3], while the Summary shows 103,220.40 [#1] — a 3,100.00 gap. The document doesn't say which figure is right.",
        citations: ["#2", "#1", "#3"],
      },
      {
        question: "What was the net margin for the quarter?",
        answer: "Using the Summary sheet, net income of 25,230.35 on revenue of 128,450.75 is a **19.64%** margin (calculated) [#1]. If the Expenses sheet total is correct instead, net income would be 3,100.00 lower [#3].",
        citations: ["#1", "#3"],
      },
    ],
  },
  {
    id: "statement-csv",
    file: "maple-bank-statement-oct.csv",
    name: "maple-bank-statement-oct.csv",
    mime: "text/csv",
    description: "October bank-statement export, 9 rows (synthetic).",
    precomputed: statement,
    suggestedQuestions: [
      {
        question: "How much came in and went out this month?",
        answer: "Money in: 3,120.00 payroll plus 1.84 interest = 3,121.84 (calculated) [#1]. Money out: 1,850.00 rent, 500.00 transfer to savings, 142.77 utilities, 64.18 and 48.90 card payments = 2,605.85 (calculated) [#1]. The 515.99 difference matches the change from the opening to the closing balance [#1].",
        citations: ["#1"],
      },
      {
        question: "What is my account number?",
        answer: "The statement export doesn't include an account number or account holder name, so I can't tell you that from this document [#1].",
        citations: ["#1"],
      },
    ],
  },
  {
    id: "receipt-png",
    file: "corner-market-receipt.png",
    name: "corner-market-receipt.png",
    mime: "image/png",
    description: "Photographed receipt image — read by OCR when live AI is on (synthetic).",
    precomputed: receipt,
    suggestedQuestions: [
      {
        question: "What did I buy and what was the total?",
        answer: "Four items: coffee beans 18.50, oat milk 7.98, sourdough 6.25 and cleaning supplies 27.80, for a 60.53 subtotal and 64.18 total with 3.65 tax [#1]. These values come from a transcription of the image, not from a text layer.",
        citations: ["#1"],
      },
    ],
  },
];

export function rewriteRefs<T>(value: T, prefix: string): T {
  return JSON.parse(JSON.stringify(value).replace(/#(\d{1,4})/g, `${prefix}$1`)) as T;
}

export function builtinSamples(): SampleCatalog {
  const files: SampleFile[] = DEFS.map((d) => ({ ...d, load: async () => bytesOf(d.file) }));
  return {
    list: () => files,
    get: (id) => files.find((f) => f.id === id),
  };
}
