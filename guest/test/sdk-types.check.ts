// Compile-time check: the real engine must satisfy the types the Lovable app relies on
// (src/lib/taxxy-engine/engine.d.ts). Type-checked by `tsc -p tsconfig.json`; never executed.
import * as real from "../src/browser/sdk.ts";
import type * as Declared from "../../src/lib/taxxy-engine/engine.d.ts";

const w: Declared.Workspace = real.createWorkspace("");
void w;
export const api: {
  createWorkspace: typeof Declared.createWorkspace;
  sampleList: typeof Declared.sampleList;
  toFriendly: typeof Declared.toFriendly;
  LIMITS: typeof Declared.LIMITS;
  SUPPORTED_SUMMARY: typeof Declared.SUPPORTED_SUMMARY;
  DISCLAIMER: typeof Declared.DISCLAIMER;
} = real;
