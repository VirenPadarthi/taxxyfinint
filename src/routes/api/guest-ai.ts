import { createFileRoute } from "@tanstack/react-router";
import { handleGuestRelay, type RelayEnv } from "@/lib/guest-relay.server";

// Public relay used by the GitHub Pages edition (guest/). Holds GROQ_API_KEY
// server-side so visitors don't need a key. See src/lib/guest-relay.server.ts.
const env = (): RelayEnv => ({
  GROQ_API_KEY: process.env["GROQ_API_KEY"],
  GUEST_ALLOWED_ORIGINS: process.env["GUEST_ALLOWED_ORIGINS"],
});

export const Route = createFileRoute("/api/guest-ai")({
  server: {
    handlers: {
      OPTIONS: ({ request }) => handleGuestRelay(request, env()),
      POST: ({ request }) => handleGuestRelay(request, env()),
    },
  },
});
