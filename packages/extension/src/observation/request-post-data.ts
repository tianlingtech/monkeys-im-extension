import { bodyLimitError } from "./body-read-error.js";
import { z } from "zod";

import { ToolError } from "../errors.js";

const MAX_RAW_BODY_CHARS = 1024 * 1024;
const PostDataSchema = z.object({
  postData: z.string(), base64Encoded: z.boolean().optional(),
});

export type PostDataEncodingSource = "base64" | "utf8" | "legacy-utf8";

export function parsePostDataBytes(raw: unknown): {
  bytes: Uint8Array; encodingSource: PostDataEncodingSource;
} {
  const value = PostDataSchema.safeParse(raw);
  if (!value.success) {
    throw new ToolError("TOOL_ERROR", "Chrome returned invalid request post data.");
  }
  const { postData, base64Encoded } = value.data;
  if (postData.length > MAX_RAW_BODY_CHARS) {
    throw bodyLimitError("Request");
  }
  const bytes = base64Encoded ? decodeBase64(postData) : encodeText(postData);
  return { bytes, encodingSource: base64Encoded === undefined ? "legacy-utf8"
    : base64Encoded ? "base64" : "utf8" };
}

function decodeBase64(value: string): Uint8Array {
  try {
    const decoded = atob(value);
    if (btoa(decoded) !== value) {
      throw new Error("Noncanonical Base64 encoding.");
    }
    return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
  } catch (error) {
    throw new ToolError("TOOL_ERROR", "Request body is not valid Base64 data.", {
      cause: error,
    });
  }
}

function encodeText(value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) !== value) {
    throw new ToolError("TOOL_ERROR", "Request body is not valid Unicode text.");
  }
  return bytes;
}
