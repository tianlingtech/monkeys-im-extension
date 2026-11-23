import { z } from "zod";
import { redactUrl } from "./url-redaction.js";

const HEADER_LIMIT = 64;
const HEADER_FIELD_LIMIT = 1024;
const HEADER_OUTPUT_LIMIT = 4096;
export const REDACTED = "[REDACTED]";

export interface NetworkHeaders {
  values: Record<string, string>;
  omitted: number;
  redacted: number;
  truncated: boolean;
  source?: "base" | "extra-info";
  extraInfo?: "pending" | "available" | "unavailable";
  statusCode?: number;
}

const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isCredentialName(name: string): boolean {
  const normalized = normalizeName(name);
  return /authorization|cookie|secret|password|credential|apikey/.test(normalized)
    || /(^|[-_])key($|[-_])/i.test(name) || normalized.endsWith("accesskey");
}

export function isSensitiveName(name: string): boolean {
  return isCredentialName(name) || normalizeName(name).includes("token");
}

// Numeric *token* fields are usage counts or prices, not credentials.
export function isSensitiveField(name: string, value: string): boolean {
  return isCredentialName(name)
    || (normalizeName(name).includes("token") && !NUMBER.test(value.trim()));
}

export function redactCredentials(text: string): string {
  return text.replace(/\b(Bearer|Basic)\s+[a-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`);
}

function redactHeaderUrls(name: string, value: string): string {
  if (name.toLowerCase() === "link") {
    return value.replace(/<([^<>]*)>/g,
      (_match, url: string) => `<${redactUrl(url)}>`);
  }
  return value.split("\n").map(redactUrl).join("\n");
}

export function requestContentType(headers: Record<string, string> = {}): string {
  const type = (Object.entries(headers).find(([key]) => key.toLowerCase() ===
    "content-type")?.[1] ?? "").split(";")[0]!.trim().toLowerCase();
  const valid = /^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+$/;
  return type.length <= HEADER_FIELD_LIMIT && valid.test(type) ? type : "";
}

export function requestMultipartContentType(
  headers: Record<string, string> = {},
): string | undefined {
  if (requestContentType(headers) !== "multipart/form-data") return undefined;
  const raw = Object.entries(headers).find(([key]) =>
    key.toLowerCase() === "content-type")?.[1];
  return raw !== undefined && raw.length <= HEADER_FIELD_LIMIT
    ? redactCredentials(raw) : undefined;
}

export function parseHeaders(
  raw: unknown,
  source: Pick<NetworkHeaders, "source" | "extraInfo" | "statusCode"> = {},
): NetworkHeaders {
  const entries = Object.entries(z.record(z.string(), z.string()).parse(raw ?? {}));
  let summary: NetworkHeaders = {
    values: {}, omitted: entries.length, redacted: 0, truncated: false, ...source,
  };
  for (const [name, value] of entries.slice(0, HEADER_LIMIT)) {
    const sensitive = name.toLowerCase() === "x-atok" || isSensitiveName(name);
    const safeValue = sensitive ? REDACTED
      : redactHeaderUrls(name, redactCredentials(value));
    const next: NetworkHeaders = {
      ...source, values: { ...summary.values,
        [name.slice(0, HEADER_FIELD_LIMIT)]: safeValue.slice(0, HEADER_FIELD_LIMIT) },
      omitted: summary.omitted - 1,
      redacted: summary.redacted + Number(safeValue !== value),
      truncated: summary.truncated || name.length > HEADER_FIELD_LIMIT
        || safeValue.length > HEADER_FIELD_LIMIT,
    };
    if (JSON.stringify(next).length > HEADER_OUTPUT_LIMIT - 16) break;
    summary = next;
  }
  return { ...summary, truncated: summary.truncated || summary.omitted > 0 };
}
