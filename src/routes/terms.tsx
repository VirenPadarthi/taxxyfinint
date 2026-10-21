import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";

const desc = "The terms that apply when you use TAXXY, the financial document workspace.";

export const Route = createFileRoute("/terms")({
  head: () => ({
    meta: [
      { title: "Terms of Service — TAXXY" },
      { name: "description", content: desc },
      { property: "og:title", content: "Terms of Service — TAXXY" },
      { property: "og:description", content: desc },
      { property: "og:type", content: "article" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: () => (
    <LegalPage
      title="Terms of Service"
      updated="October 2026"
      sections={[
        { heading: "Using TAXXY", body: "TAXXY organizes financial documents you upload. You must only upload documents you have the right to share, and you are responsible for activity on your account." },
        { heading: "Not financial advice", body: "Structured figures and assistant answers are generated automatically and may contain mistakes. Always verify against the original documents before filing taxes or making financial decisions." },
        { heading: "Fair use limits", body: "To keep the service available for everyone, each account may process up to 10 documents and send up to 60 assistant messages per 24 hours, with files up to 15 MB." },
        { heading: "Your content", body: "You keep ownership of everything you upload. You grant us permission to process it only to provide the service to you." },
        { heading: "Ending your account", body: "You can delete your account at any time from Settings, which permanently removes your documents and data. We may suspend accounts that abuse the service." },
        { heading: "No warranty", body: "The service is provided as is, without warranties of any kind, to the extent permitted by law." },
      ]}
    />
  ),
});
