import { redactJson } from "../observation/json-redaction.js";
import { redactTextUrls } from "../observation/url-redaction.js";
import { isSensitiveName } from "../observation/network-headers.js";

const MASK = "[REDACTED]";

export function safeChatText(value: string, secret?: string): string {
  const text = secret ? value.replaceAll(secret, MASK) : value;
  return redactTextUrls(text)
    .replace(
      /\b(?:mk[ym]_[\w-]+|sk-(?:proj-|ant-|or-)?[\w-]{8,}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)\b/g,
      MASK,
    )
    .replace(/\b(Bearer|Basic)\s+[a-z0-9._~+/=-]+/gi, `$1 ${MASK}`)
    .replace(
      /\b(password|secret|api[ _-]?key|access[ _-]?token|session[ _-]?id)\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi,
      `$1=${MASK}`,
    )
    .split("\n")
    .map((line) =>
      /password|passwd|secret|api[ _-]?key|access[ _-]?token|session[ _-]?id/i.test(
        line,
      )
        ? line.replace(
            /\bvalue=(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s]+)/gi,
            `value="${MASK}"`,
          )
        : line,
    )
    .join("\n");
}

export function safeChatDiagnostic(value: string): string {
  const text = safeChatText(redactJson(value).text);
  const escape = text.indexOf("\\");
  const readable = escape < 0 ? text : text.slice(0, escape);
  for (const field of readable.matchAll(/\b[\w-]+\b/g)) {
    const name = field[0];
    const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (isSensitiveName(name) || /^session(?:id)?$/.test(normalized))
      return text.slice(0, field.index) + MASK;
  }
  return escape < 0 ? text : readable + MASK;
}

export function safeToolOutput(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const json = redactJson(JSON.stringify(value)).text;
  return redactValues(JSON.parse(json)) as Record<string, unknown>;
}

function redactValues(value: unknown): unknown {
  if (typeof value === "string") return safeChatText(value);
  if (Array.isArray(value)) return value.map(redactValues);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        /^(?:session|session[_-]?id)$/i.test(key) ? MASK : redactValues(item),
      ]),
    );
  }
  return value;
}

export function chatError(error: unknown, secret?: string): string {
  const message = error instanceof Error ? error.message : "Unknown chat error.";
  return safeChatText(message, secret).slice(0, 1000);
}
