import {
  isSensitiveField, isSensitiveName, REDACTED, redactCredentials,
} from "./network-headers.js";

const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;

export function redactJson(text: string): { text: string; redacted: boolean } {
  try {
    JSON.parse(text);
  } catch {
    const safe = redactCredentials(text);
    return { text: safe, redacted: safe !== text };
  }
  const tokens = new RegExp(JSON_STRING);
  const parts: string[] = [];
  let copiedUntil = 0;
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const value = JSON.parse(token[0]) as string;
    const next = skipSpace(text, tokens.lastIndex);
    const start = text[next] === ":" && isSensitiveName(value)
      ? skipSpace(text, next + 1) : -1;
    const end = start < 0 ? -1 : valueEnd(text, start);
    if (start >= 0 && isSensitiveField(value, text.slice(start, end))) {
      parts.push(text.slice(copiedUntil, start), JSON.stringify(REDACTED));
      copiedUntil = end;
      tokens.lastIndex = end;
    } else if (text[next] !== ":") {
      const safe = redactCredentials(value);
      if (safe === value) continue;
      parts.push(text.slice(copiedUntil, token.index), JSON.stringify(safe));
      copiedUntil = tokens.lastIndex;
    }
  }
  if (copiedUntil === 0) return { text, redacted: false };
  parts.push(text.slice(copiedUntil));
  return { text: parts.join(""), redacted: true };
}

function skipSpace(text: string, start: number): number {
  let index = start;
  while (index < text.length && /\s/.test(text[index]!)) index += 1;
  return index;
}

function stringEnd(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === "\\") index += 2;
    else if (text[index++] === '"') return index;
  }
  throw new Error("Invalid JSON string boundary.");
}

function valueEnd(text: string, start: number): number {
  if (text[start] === '"') return stringEnd(text, start);
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') index = stringEnd(text, index) - 1;
    else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") {
      if (depth === 0) return index;
      if (--depth === 0) return index + 1;
    } else if (depth === 0 && /[\s,]/.test(char!)) return index;
  }
  return text.length;
}
