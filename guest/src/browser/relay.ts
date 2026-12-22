// Relay add-on for the Lovable app's /try page (bundled via sdk.ts only).
// The GitHub Pages build (main.ts) never imports this file, so it contains no relay code.
import { Workspace } from "./engine.ts";
import { toFriendly as baseFriendly, type FriendlyError, type ProviderWording } from "./errors.ts";

/** A Workspace that, when the visitor has no Groq key, sends Groq requests to `relayUrl` (a server that holds the key). */
export class RelayWorkspace extends Workspace {
  relayUrl = "";
  override groqVia(): "key" | "relay" | "" {
    return this.keys.groq ? "key" : this.relayUrl ? "relay" : "";
  }
  override groqLabel(): "groq" | "relay" {
    return this.groqVia() === "relay" ? "relay" : "groq";
  }
  protected override groqEndpoint(): string | undefined {
    return this.relayUrl || undefined;
  }
}

/** Wording for failures of TAXXY's shared connection, where the visitor has no key to fix. */
const RELAY: ProviderWording = {
  name: "TAXXY's shared AI connection",
  messages: {
    provider_auth: { title: "The shared AI connection isn't working", message: "TAXXY's shared connection to Groq isn't available right now. This isn't anything you did.", hint: "Try again later." },
    provider_unavailable: { title: "The shared AI connection is unavailable", message: "TAXXY's shared connection couldn't complete the request.", hint: "Try again in a moment." },
    provider_rate_limited: { title: "TAXXY is busy right now", message: "The free shared AI connection has hit its limit for the moment, because everyone using TAXXY shares it.", hint: "Wait a minute or two and press Retry." },
    provider_network: { title: "Couldn't reach TAXXY's AI connection", message: "Your browser couldn't connect to TAXXY's shared AI connection. You may be offline, or a network filter blocked it.", hint: "Check your connection and try again." },
    provider_too_large: { title: "Too large for the shared connection", message: "This request is bigger than TAXXY's shared connection accepts (about 4 MB for photos).", hint: "Use a smaller photo or a shorter document." },
    provider_rejected: { title: "The request wasn't accepted", message: "TAXXY's shared connection only accepts its standard models and requests.", hint: "Try again, or start a new session." },
    provider_model_unavailable: { title: "Model not available", message: "That model isn't available through TAXXY's shared connection.", hint: "Try again later." },
  },
};

export function toFriendly(e: unknown, provider = ""): FriendlyError {
  return provider === "relay" ? baseFriendly(e, provider, RELAY) : baseFriendly(e, provider);
}
