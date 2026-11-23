export type DigestFactory = () => {
  update(bytes: Uint8Array): unknown;
  digest(): Uint8Array;
  destroy(): void;
};

export async function readHashResponse(
  response: Response, maxBytes: number, signal: AbortSignal,
  createDigest: DigestFactory,
) {
  const names = ["content-type", "content-length", "cache-control",
    "etag", "last-modified", "retry-after"];
  const headers = Object.fromEntries(names.flatMap((name) => {
    const value = response.headers.get(name);
    return value === null ? [] : [[name, value.slice(0, 1000)]];
  }));
  const reader = response.body?.getReader();
  const digest = createDigest();
  let bytesRead = 0;
  let termination: "eof" | "byte-limit" | "timeout" | "read-error" = "eof";
  try {
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const remaining = maxBytes - bytesRead;
      const bytes = chunk.value.subarray(0, remaining);
      digest.update(bytes);
      bytesRead += bytes.length;
      if (chunk.value.length > remaining) { termination = "byte-limit"; break; }
    }
  } catch {
    termination = signal.aborted ? "timeout" : "read-error";
  } finally {
    if (reader) {
      try { await reader.cancel(); } catch {
        if (termination === "eof") termination = signal.aborted ? "timeout" : "read-error";
      } finally { reader.releaseLock(); }
    }
  }
  try {
    const complete = termination === "eof";
    const sha256 = complete ? Array.from(digest.digest(),
      (byte) => byte.toString(16).padStart(2, "0")).join("") : null;
    return { status: response.status, headers, bytesRead, complete, sha256,
      responseBodyFormat: "hashOnly" as const, termination };
  } finally { digest.destroy(); }
}
