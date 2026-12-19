import { HttpError } from "./types.ts";

/**
 * Bounded decompression using the platform's DecompressionStream (available in
 * Workers and Node). Stops and throws as soon as output exceeds `maxOut`, so a
 * compression bomb never fully materialises in memory.
 */
export async function inflateBounded(
  data: Uint8Array,
  format: "deflate" | "deflate-raw",
  maxOut: number,
): Promise<Uint8Array> {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const pump = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      total += value.byteLength;
      if (total > maxOut) {
        await reader.cancel().catch(() => {});
        throw new HttpError(422, "decompression_limit", "The file expands beyond TAXXY's safety limits.");
      }
      chunks.push(value);
    }
  })();
  const write = (async () => {
    try {
      await writer.write(data as Uint8Array<ArrayBuffer>);
      await writer.close();
    } catch {
      /* surfaced through the reader */
    }
  })();
  try {
    await Promise.all([pump, write]);
  } catch (e) {
    await writer.abort().catch(() => {});
    if (e instanceof HttpError) throw e;
    throw new HttpError(422, "corrupt_file", "The file appears to be damaged and could not be read.");
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}
