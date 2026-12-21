// Public entry point used by the Lovable app's /try page.
// scripts/build-engine.mjs bundles this file into src/lib/taxxy-engine/engine.js,
// and src/lib/taxxy-engine/engine.d.ts describes it (checked by test/sdk-types.check.ts).
import { builtinSamples } from "../core/samples.ts";
import { SUPPORTED_SUMMARY } from "../core/files.ts";
import { DISCLAIMER } from "../core/export.ts";
import { Workspace, LIMITS } from "./engine.ts";
import { toFriendly } from "./errors.ts";

export { Workspace, LIMITS, toFriendly, SUPPORTED_SUMMARY, DISCLAIMER };

export interface SampleInfo {
  id: string;
  name: string;
  description: string;
}

/** The four synthetic sample documents. */
export function sampleList(): SampleInfo[] {
  return builtinSamples()
    .list()
    .map((s) => ({ id: s.id, name: s.name, description: s.description }));
}

/** A new in-memory session. `relayUrl` is TAXXY's Groq relay ("" for none). */
export function createWorkspace(relayUrl: string): Workspace {
  const w = new Workspace({ fetch: (i, init) => fetch(i, init), samples: builtinSamples(), now: Date.now });
  w.relayUrl = relayUrl;
  return w;
}
