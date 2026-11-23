import { ToolError } from "../errors.js";
import { redactJson } from "./json-redaction.js";
import {
  isSensitiveField, isSensitiveName, REDACTED, redactCredentials,
} from "./network-headers.js";
import { parsePostDataBytes } from "./request-post-data.js";

const MAX_PARTS = 128;
const MAX_HEADER_BYTES = 8192;
const MAX_NAME_CHARS = 1024;
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+/;

export type MultipartPart = {
  kind: "field"; name: string; value: string; truncated: boolean;
} | {
  kind: "file"; name: string; filename: string; mimeType?: string; omitted: true;
};

export interface MultipartRequestBody {
  state: "available";
  source: "Network.getRequestPostData";
  format: "multipart";
  parts: MultipartPart[];
  omittedParts: number;
  partial: true;
  filesOmitted: boolean;
  truncated: boolean;
  redacted: boolean;
}

interface RawPart {
  name: string;
  filename?: string;
  mimeType?: string;
  value?: string;
}

function invalid(message: string): never {
  throw new ToolError("TOOL_ERROR", `Multipart request body ${message}.`);
}

export function parseMultipartRequestBody(
  raw: unknown, contentType: string, maxChars: number,
): MultipartRequestBody {
  if (!Number.isSafeInteger(maxChars) || maxChars < 0) {
    invalid("has an invalid output budget");
  }
  const boundary = parseBoundary(contentType);
  const { bytes } = parsePostDataBytes(raw);
  const parts = readParts(bytes, boundary);
  const sanitized = parts.map(sanitizePart);
  let remaining = maxChars;
  const output = sanitized.map(({ part }) => {
    if (part.kind === "file") return part;
    const value = part.value.slice(0, remaining);
    remaining -= value.length;
    return { ...part, value, truncated: value.length < part.value.length };
  });
  return {
    state: "available", source: "Network.getRequestPostData", format: "multipart",
    parts: output, omittedParts: 0, partial: true,
    filesOmitted: output.some((part) => part.kind === "file"),
    truncated: output.some((part) => part.kind === "field" && part.truncated),
    redacted: sanitized.some(({ redacted }) => redacted),
  };
}

function parseBoundary(contentType: string): string {
  if (contentType.length > MAX_HEADER_BYTES) invalid("has an oversized Content-Type");
  const { type, parameters } = parseParameters(contentType);
  const boundary = parameters.get("boundary");
  if (type !== "multipart/form-data" || !boundary
    || !/^[0-9A-Za-z'()+_,./:=? -]{1,70}$/.test(boundary)
    || boundary.endsWith(" ")) invalid("has an invalid multipart boundary");
  if ([...parameters.keys()].some((key) => key !== "boundary")) {
    invalid("uses unsupported multipart Content-Type parameters");
  }
  return boundary;
}

function parseParameters(value: string, escaping: "mime" | "literal" = "mime"): {
  type: string; parameters: Map<string, string>;
} {
  if (/[\x00-\x08\x0a-\x1f\x7f]/.test(value)) {
    invalid("contains invalid header characters");
  }
  const separator = value.indexOf(";");
  const type = (separator < 0 ? value : value.slice(0, separator)).trim().toLowerCase();
  const parameters = new Map<string, string>();
  let tail = separator < 0 ? "" : value.slice(separator);
  while (tail) {
    const key = /^;[ \t]*([!#$%&'*+.^_`|~0-9A-Za-z-]+)[ \t]*=[ \t]*/.exec(tail);
    if (!key) invalid("has malformed header parameters");
    const name = key[1]!.toLowerCase();
    if (parameters.has(name)) invalid("has duplicate header parameters");
    const parsed = parameterValue(tail.slice(key[0].length), escaping);
    parameters.set(name, parsed.value);
    tail = parsed.rest.trimStart();
  }
  return { type, parameters };
}

function parameterValue(
  tail: string, escaping: "mime" | "literal",
): { value: string; rest: string } {
  if (tail[0] !== '"') {
    const token = TOKEN.exec(tail)?.[0];
    if (!token) invalid("has malformed header parameters");
    return { value: token, rest: tail.slice(token.length) };
  }
  let value = "";
  for (let index = 1; index < tail.length; index += 1) {
    const char = tail[index]!;
    if (char === '"') return { value, rest: tail.slice(index + 1) };
    if (char === "\\" && escaping === "mime") {
      if (index + 1 === tail.length) break;
      value += tail[++index];
    } else if (/[\x00-\x1f\x7f]/.test(char)) {
      invalid("contains invalid header characters");
    } else value += char;
  }
  return invalid("has unterminated quoted header parameters");
}

function byteString(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; start += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
  }
  return chunks.join("");
}

function readParts(bytes: Uint8Array, boundary: string): RawPart[] {
  const text = byteString(bytes);
  const marker = `--${boundary}`;
  if (!text.startsWith(marker)) invalid("has no initial boundary");
  let cursor = marker.length;
  const parts: RawPart[] = [];
  while (true) {
    if (text.slice(cursor, cursor + 2) === "--") {
      if (!["", "\r\n"].includes(text.slice(cursor + 2))) {
        invalid("has unsupported data after its closing boundary");
      }
      return parts;
    }
    if (text.slice(cursor, cursor + 2) !== "\r\n") {
      invalid("has a malformed boundary line");
    }
    if (parts.length === MAX_PARTS) invalid("exceeds the part count limit");
    const headerStart = cursor + 2;
    const headerEnd = text.indexOf("\r\n\r\n", headerStart);
    if (headerEnd < 0 || headerEnd - headerStart > MAX_HEADER_BYTES) {
      invalid("has missing or oversized part headers");
    }
    const end = nextBoundary(text, marker, headerEnd + 4);
    const metadata = parsePartHeaders(decode(bytes.subarray(headerStart, headerEnd)));
    const value = metadata.filename === undefined
      ? decode(bytes.subarray(headerEnd + 4, end)) : undefined;
    parts.push({ ...metadata, ...(value === undefined ? {} : { value }) });
    cursor = end + 2 + marker.length;
  }
}

function nextBoundary(text: string, marker: string, start: number): number {
  const delimiter = `\r\n${marker}`;
  for (let index = text.indexOf(delimiter, start); index >= 0;
    index = text.indexOf(delimiter, index + delimiter.length)) {
    const rest = index + delimiter.length;
    if (text.slice(rest, rest + 2) === "\r\n") return index;
    if (text.slice(rest, rest + 2) === "--"
      && ["", "\r\n"].includes(text.slice(rest + 2))) return index;
  }
  return invalid("has no complete closing boundary");
}

function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    throw new ToolError("TOOL_ERROR", "Multipart field or header is not valid UTF-8.", {
      cause: error,
    });
  }
}

function parsePartHeaders(text: string): Omit<RawPart, "value"> {
  const headers = new Map<string, string>();
  for (const line of text.split("\r\n")) {
    const match = /^([A-Za-z0-9-]+):[ \t]*([^\r\n]*)$/.exec(line);
    if (!match) invalid("contains unsupported or malformed part headers");
    const name = match[1]!.toLowerCase();
    if (!["content-disposition", "content-type"].includes(name) || headers.has(name)) {
      invalid("contains unsupported or duplicate part headers");
    }
    headers.set(name, match[2]!.trimEnd());
  }
  const disposition = headers.get("content-disposition");
  if (!disposition) invalid("has no Content-Disposition");
  const { type, parameters } = parseParameters(disposition, "literal");
  const name = parameters.get("name");
  const filename = parameters.get("filename");
  if (type !== "form-data" || name === undefined || name.length > MAX_NAME_CHARS
    || (filename?.length ?? 0) > MAX_NAME_CHARS) invalid("has invalid part metadata");
  if ([...parameters.keys()].some((key) => !["name", "filename"].includes(key))) {
    invalid("uses unsupported Content-Disposition parameters");
  }
  const mimeType = partMime(headers.get("content-type"), filename !== undefined);
  return { name, ...(filename === undefined ? {} : { filename }),
    ...(mimeType === undefined ? {} : { mimeType }) };
}

function partMime(value: string | undefined, isFile: boolean): string | undefined {
  if (value === undefined) return undefined;
  const { type, parameters } = parseParameters(value);
  if (!/^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+$/.test(type)) {
    invalid("has invalid part Content-Type");
  }
  if (!isFile && (type !== "text/plain"
    || [...parameters.keys()].some((key) => key !== "charset")
    || (parameters.has("charset")
      && !/^utf-?8$/i.test(parameters.get("charset")!)))) {
    invalid("uses an unsupported ordinary field Content-Type");
  }
  return type;
}

function sanitizePart(raw: RawPart): { part: MultipartPart; redacted: boolean } {
  const name = redactCredentials(raw.name);
  const decodedName = raw.name.replace(/%([0-9a-f]{2})/gi,
    (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  const sensitive = isSensitiveName(decodedName);
  if (raw.filename !== undefined) {
    const filename = sensitive ? REDACTED : redactCredentials(raw.filename);
    return { part: { kind: "file", name, filename, omitted: true,
      ...(raw.mimeType ? { mimeType: raw.mimeType } : {}) },
    redacted: name !== raw.name || filename !== raw.filename };
  }
  const value = raw.value!;
  const safe = isSensitiveField(decodedName, value) ? REDACTED : redactJson(value).text;
  return { part: { kind: "field", name, value: safe, truncated: false },
    redacted: name !== raw.name || safe !== value };
}
