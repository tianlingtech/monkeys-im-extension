import { readHashResponse } from "./request-hash-page.js";
import type { DigestFactory } from "./request-hash-page.js";

interface RequestOptions {
  expectedOrigin: string;
  url: string;
  method: string;
  allowWrite: boolean;
  body?: string;
  contentType?: string;
  timeoutMs: number;
  maxBytes: number;
  responseBodyFormat?: "text" | "binary" | "hashOnly";
  prefixBytes?: number;
}

export async function requestInPage(
  input: RequestOptions, readBody = readRequestResponse,
  readHash = readHashResponse, createDigest?: DigestFactory,
) {
  const url = new URL(input.url, input.expectedOrigin);
  if (location.origin !== input.expectedOrigin || url.origin !== location.origin
    || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    return { error: "ORIGIN_MISMATCH" };
  }
  if (!["GET", "HEAD"].includes(input.method) && !input.allowWrite) {
    return { error: "WRITE_NOT_ALLOWED" };
  }
  if (input.body && new TextEncoder().encode(input.body).length > 65_536) {
    return { error: "BODY_TOO_LARGE" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);
  try {
    const response = await fetch(url.href, {
      method: input.method, body: input.body,
      headers: input.contentType ? { "Content-Type": input.contentType } : {},
      credentials: "same-origin", mode: "same-origin", redirect: "manual",
      signal: controller.signal, cache: "no-store",
    });
    if (response.type === "opaqueredirect") {
      return { code: "REDIRECT_NOT_FOLLOWED" as const,
        status: null, location: null, redirectFollowed: false as const };
    }
    if (input.responseBodyFormat === "hashOnly") {
      if (!createDigest) throw new Error("Hash runtime is unavailable.");
      return await readHash(response, input.maxBytes, controller.signal, createDigest);
    }
    return await readBody(response, input.maxBytes,
      input.responseBodyFormat);
  } catch {
    return { error: controller.signal.aborted ? "REQUEST_TIMEOUT" : "REQUEST_FAILED" };
  } finally {
    clearTimeout(timer);
  }
}

export async function readRequestResponse(
  response: Response, maxBytes: number, format?: "text" | "binary",
) {
  const names = ["content-type", "content-length", "cache-control",
    "etag", "last-modified", "retry-after"];
  const headers = Object.fromEntries(names.flatMap((name) => {
    const value = response.headers.get(name);
    return value === null ? [] : [[name, value.slice(0, 1000)]];
  }));
  const type = response.headers.get("content-type") ?? "";
  const textual = /^(text\/|application\/(?:[\w.-]+\+)?json\b|application\/xml\b)/i;
  if (format !== "binary" && !textual.test(type)) {
    await response.body?.cancel();
    return { status: response.status, headers, body: "", bytesRead: 0,
      truncated: false, bodyOmitted: "unsupported-content-type" };
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  let truncated = false;
  try {
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const remaining = maxBytes - bytesRead;
      chunks.push(chunk.value.slice(0, remaining));
      bytesRead += Math.min(chunk.value.length, remaining);
      if (bytesRead >= maxBytes) { truncated = true; break; }
    }
  } finally {
    if (reader) {
      try { await reader.cancel(); } finally { reader.releaseLock(); }
    }
  }
  const bytes = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  if (format === "binary") {
    const encoded = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
    return { status: response.status, headers, bytesRead, truncated,
      responseBodyFormat: "binary" as const, encoded };
  }
  return { status: response.status, headers,
    body: new TextDecoder().decode(bytes), bytesRead, truncated };
}
