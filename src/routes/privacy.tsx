import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";

const desc = "How TAXXY collects, stores and protects your financial documents and account data.";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy Policy — TAXXY" },
      { name: "description", content: desc },
      { property: "og:title", content: "Privacy Policy — TAXXY" },
      { property: "og:description", content: desc },
      { property: "og:type", content: "article" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: () => (
    <LegalPage
      title="Privacy Policy"
      updated="October 2026"
      sections={[
        { heading: "What we collect", body: "Your email address and name from sign-up, the documents you upload, the data structured from them, your assistant conversations, and optional company details you enter in Settings." },
        { heading: "How we use it", body: "Only to provide the service: reading and organizing your documents, answering your questions, generating reports, and — if you turn it on — emailing reports to your sign-up address. We do not sell your data or use it for advertising." },
        { heading: "Processing partners", body: "Documents and questions are processed by third-party language model providers solely to produce your results. Optional email reports are sent through Gmail." },
        { heading: "Trying TAXXY without an account", body: "On the Try page, the files you add and your questions are kept only in your browser tab's memory and are never written to our database, file storage, cookies or browser storage. To analyse a document or answer a question, its text (or the image, for photos) passes through TAXXY's relay to Groq, the AI service, which may search the web for general questions. The relay adds TAXXY's API key and forwards the request; its code does not store or log what you send, though our hosting provider may keep standard request records such as time, IP address and status. Groq handles the content under its own terms. The session, and everything in it, is deleted when you end it, close or reload the tab, after 15 minutes without activity, or after 60 minutes." },
        { heading: "Storage and security", body: "Files are kept in private storage. Access rules ensure each account can only see its own data and the workspaces it has been invited to." },
        { heading: "Your choices", body: "You can switch off email reports at any time in Settings. You can delete individual documents, or permanently delete your whole account and all its data from Settings." },
        { heading: "Contact", body: "Questions about privacy can be sent to the TAXXY team at the email address shown on our social media pages." },
      ]}
    />
  ),
});
