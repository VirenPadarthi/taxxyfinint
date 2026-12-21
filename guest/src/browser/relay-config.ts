// Address of TAXXY's Groq relay (the /api/guest-ai route of the Lovable app).
// Filled in at build time from guest/relay.json by scripts/build-pages.mjs.
// Empty means no shared connection: visitors need their own key, as before.
declare const __TAXXY_RELAY_URL__: string | undefined;
export const RELAY_URL: string = typeof __TAXXY_RELAY_URL__ === "string" ? __TAXXY_RELAY_URL__ : "";
