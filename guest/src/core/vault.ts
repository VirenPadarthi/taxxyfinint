// Per-session envelope encryption ("crypto-shredding").
//
// D1 keeps point-in-time recovery history (Time Travel) that cannot be disabled,
// so rows TAXXY deletes would otherwise stay recoverable by the account owner for
// the Time Travel window. Every document-derived column is therefore encrypted
// with AES-256-GCM under a random per-session key that lives only as a private
// R2 object. Cleanup destroys that key first; R2 has no object versioning, so any
// copy of the rows left in D1 history is ciphertext without a key.

import type { BlobStore } from "./types.ts";
import { HttpError } from "./types.ts";
import { randomBytes, toBase64 } from "./util.ts";

export const keyObject = (sessionId: string) => `s/${sessionId}/key`;

const fromB64 = (s: string) => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export interface Vault {
  enc(plain: string | null | undefined): Promise<string | null>;
  dec(cipher: string | null | undefined): Promise<string | null>;
}

export async function createSessionKey(store: BlobStore, sessionId: string) {
  await store.put(keyObject(sessionId), randomBytes(32), { httpMetadata: { contentType: "application/octet-stream" } });
}

async function loadKey(store: BlobStore, sessionId: string): Promise<CryptoKey> {
  const obj = await store.get(keyObject(sessionId));
  if (!obj) throw new HttpError(410, "session_gone", "Session ended.");
  const raw = new Uint8Array(await obj.arrayBuffer());
  return crypto.subtle.importKey("raw", raw as Uint8Array<ArrayBuffer>, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/**
 * Returns an encrypt/decrypt pair bound to one session. The key is loaded lazily
 * and held only for the lifetime of this object (one request or one job run),
 * never in a process-wide cache that could outlive the session.
 */
export function vaultFor(store: BlobStore, sessionId: string): Vault {
  let key: Promise<CryptoKey> | null = null;
  const getKey = () => (key ??= loadKey(store, sessionId));
  const aad = new TextEncoder().encode(sessionId) as Uint8Array<ArrayBuffer>;
  return {
    async enc(plain) {
      if (plain === null || plain === undefined) return null;
      const iv = randomBytes(12) as Uint8Array<ArrayBuffer>;
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, await getKey(), new TextEncoder().encode(plain));
      return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(ct))}`;
    },
    async dec(cipher) {
      if (cipher === null || cipher === undefined) return null;
      const [v, iv, ct] = cipher.split(".");
      if (v !== "v1" || !iv || !ct) throw new HttpError(500, "bad_ciphertext", "Stored data could not be read.");
      const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) as Uint8Array<ArrayBuffer>, additionalData: aad }, await getKey(), fromB64(ct) as Uint8Array<ArrayBuffer>);
      return new TextDecoder().decode(pt);
    },
  };
}

/** Destroy the session key (first step of cleanup) and forget any cached copy. */
export async function shredSessionKey(store: BlobStore, sessionId: string) {
  await store.delete(keyObject(sessionId));
}

export async function decRows<T extends Record<string, unknown>>(v: Vault, rows: T[], cols: (keyof T)[]): Promise<T[]> {
  return Promise.all(
    rows.map(async (r) => {
      const out = { ...r };
      for (const c of cols) (out as Record<string, unknown>)[c as string] = await v.dec(r[c] as string | null);
      return out;
    }),
  );
}
