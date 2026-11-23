import { bodyLimitError } from "./body-read-error.js";
import { z } from "zod";

import { ToolError } from "../errors.js";
import { redactJson } from "./json-redaction.js";
import { isSensitiveField, REDACTED } from "./network-headers.js";

const MAX_RAW_BODY_CHARS = 1024 * 1024;
const BodySchema = z.object({ body: z.string(), base64Encoded: z.boolean() });
const PostDataSchema = z.object({
  postData: z.string(), base64Encoded: z.boolean().optional(),
});

export interface NetworkBody {
  state: "available";
  text: string;
  truncated: boolean;
  redacted: boolean;
}

export type RequestBody = { state: "absent" } | (NetworkBody & {
  source: "Network.getRequestPostData";
});

export function isTextMime(mimeType: string): boolean {
  const type = mimeType.split(";")[0]!.trim();
  return /^text\//i.test(type)
    || /^(application|image)\/([a-z0-9.-]+\+)?(json|xml|javascript|x-javascript)$/i
      .test(type);
}

export function parseBody(raw: unknown, maxChars: number): NetworkBody {
  const value = BodySchema.safeParse(raw);
  if (!value.success) {
    throw new ToolError("TOOL_ERROR", "Chrome returned an invalid response body.");
  }
  if (value.data.body.length > MAX_RAW_BODY_CHARS) {
    throw bodyLimitError("Response");
  }
  const text = value.data.base64Encoded
    ? decodeText(value.data.body, "Response") : repairUtf8(value.data.body);
  const sanitized = redactJson(text);
  return {
    state: "available", text: sanitized.text.slice(0, maxChars),
    truncated: sanitized.text.length > maxChars, redacted: sanitized.redacted,
  };
}

export function isRequestTextMime(mimeType: string): boolean {
  return isTextMime(mimeType) || mimeType === "application/x-www-form-urlencoded";
}

export function parseRequestBody(
  raw: unknown, mimeType: string, maxChars: number,
): RequestBody {
  const value = PostDataSchema.safeParse(raw);
  if (!value.success) {
    throw new ToolError("TOOL_ERROR", "Chrome returned invalid request post data.");
  }
  if (value.data.postData.length > MAX_RAW_BODY_CHARS) {
    throw bodyLimitError("Request");
  }
  const text = value.data.base64Encoded
    ? decodeText(value.data.postData, "Request") : value.data.postData;
  const sanitized = mimeType === "application/x-www-form-urlencoded"
    ? redactForm(text) : redactJson(text);
  return {
    state: "available", source: "Network.getRequestPostData",
    text: sanitized.text.slice(0, maxChars), truncated: sanitized.text.length > maxChars,
    redacted: sanitized.redacted,
  };
}

function redactForm(text: string): { text: string; redacted: boolean } {
  const fields = text.split("&").map((field) => {
    const equals = field.indexOf("=");
    const key = equals < 0 ? field : field.slice(0, equals);
    const raw = equals < 0 ? "" : field.slice(equals + 1);
    const name = decodeForm(key);
    const value = decodeForm(raw);
    const safe = isSensitiveField(name, value) ? REDACTED : redactJson(value).text;
    return safe === value ? field : `${key}=${encodeURIComponent(safe)}`;
  }).join("&");
  return { text: fields, redacted: fields !== text };
}

function decodeForm(value: string): string {
  try { return decodeURIComponent(value.replace(/\+/g, " ")); } catch (error) {
    throw new ToolError("TOOL_ERROR", "Request body contains invalid form encoding.", {
      cause: error,
    });
  }
}

function decodeText(body: string, kind: "Request" | "Response"): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(body), (char) => char.charCodeAt(0)),
    );
  } catch (error) {
    throw new ToolError("TOOL_ERROR", `${kind} body is not valid UTF-8 text.`, {
      cause: error,
    });
  }
}

// windows-1252 characters for bytes 0x80..0x9f; 0xa0..0xff map to themselves.
const C1_CHARS = "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021"
  + "\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f"
  + "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014"
  + "\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

function windows1252Byte(char: string): number | undefined {
  const code = char.charCodeAt(0);
  if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) return code;
  const index = C1_CHARS.indexOf(char);
  return index < 0 ? undefined : 0x80 + index;
}

// Chrome decodes text responses without a charset as windows-1252; undo that
// when the original bytes are valid UTF-8.
function repairUtf8(text: string): string {
  if (!/[^\x00-\x7f]/.test(text)) return text;
  const bytes = Array.from(text, windows1252Byte);
  if (bytes.includes(undefined)) return text;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(bytes as number[]));
  } catch {
    // Not UTF-8 underneath: the windows-1252 text is the faithful reading.
    return text;
  }
}
