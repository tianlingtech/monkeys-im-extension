import { z } from "zod";

import { ToolError } from "../errors.js";
import {
  parsePostDataBytes, type PostDataEncodingSource,
} from "./request-post-data.js";

const ENCODING_CHUNK_BYTES = 32768;
const CharacterLimitSchema = z.number().int().nonnegative();

export interface BinaryRequestBody {
  state: "available";
  format: "base64";
  data: string;
  byteLength: number;
  returnedBytes: number;
  truncated: boolean;
  redacted: false;
  source: "Network.getRequestPostData";
  encodingSource: PostDataEncodingSource;
  completeness: "unknown";
}

export function parseBinaryRequestBody(
  raw: unknown, maxChars: number,
): BinaryRequestBody {
  const { bytes, encodingSource } = parsePostDataBytes(raw);
  const data = encodeBytes(bytes);
  const byteLength = bytes.length;
  return limitBinaryRequestBody({
    state: "available", format: "base64", data, byteLength,
    returnedBytes: byteLength, truncated: false, redacted: false,
    source: "Network.getRequestPostData", completeness: "unknown",
    encodingSource,
  }, maxChars);
}

export function limitBinaryRequestBody(
  body: BinaryRequestBody, maxChars: number,
): BinaryRequestBody {
  if (!CharacterLimitSchema.safeParse(maxChars).success) {
    throw new ToolError("TOOL_ERROR", "Binary body character limit is invalid.");
  }
  const data = body.data.slice(0, Math.floor(maxChars / 4) * 4);
  return { ...body, data, returnedBytes: decodedLength(data),
    truncated: body.truncated || data.length < body.data.length };
}

function encodeBytes(bytes: Uint8Array): string {
  const parts = Array.from({ length: Math.ceil(bytes.length / ENCODING_CHUNK_BYTES) },
    (_, index) => String.fromCharCode(...bytes.subarray(
      index * ENCODING_CHUNK_BYTES, (index + 1) * ENCODING_CHUNK_BYTES,
    )));
  return btoa(parts.join(""));
}

function decodedLength(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return data.length / 4 * 3 - padding;
}
