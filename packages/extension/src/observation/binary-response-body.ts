import { BodyReadError } from "./body-read-error.js";
import { z } from "zod";
import { ToolError } from "../errors.js";

const MAX_BYTES = 1024 * 1024;
const BodySchema = z.object({ body: z.string(), base64Encoded: z.boolean() });

export interface BinaryResponseBody {
  state: "available";
  format: "binary";
  byteLength: number;
  sha256: string;
  prefixHex: string;
  prefixBytes: number;
  truncated: false;
  completeness: "chrome-response-body";
}

export async function parseBinaryResponseBody(
  raw: unknown, prefixBytes = 0,
): Promise<BinaryResponseBody> {
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) {
    throw new ToolError("TOOL_ERROR", "Chrome returned an invalid response body.");
  }
  const { body, base64Encoded } = parsed.data;
  if (body.length > (base64Encoded ? Math.ceil(MAX_BYTES / 3) * 4 : MAX_BYTES)) {
    throw new BodyReadError("too_large", "Binary response exceeds the 1 MiB read limit. " +
      "Lowering prefixBytes or maxChars does not bypass it. " +
      "Use includeBody=false to omit this body.");
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = base64Encoded ? Uint8Array.from(atob(body), (char) => char.charCodeAt(0))
      : new TextEncoder().encode(body);
  } catch (error) {
    throw new ToolError("TOOL_ERROR", "Invalid binary response encoding.", { cause: error });
  }
  if (bytes.length > MAX_BYTES) {
    throw new BodyReadError("too_large", "Binary response exceeds the 1 MiB read limit. " +
      "Lowering prefixBytes or maxChars does not bypass it. " +
      "Use includeBody=false to omit this body.");
  }
  const hex = (array: Uint8Array) => Array.from(array,
    (value) => value.toString(16).padStart(2, "0")).join("");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const prefix = bytes.slice(0, prefixBytes);
  return { state: "available", format: "binary", byteLength: bytes.length,
    sha256: hex(digest), prefixHex: hex(prefix), prefixBytes: prefix.length,
    truncated: false, completeness: "chrome-response-body" };
}
