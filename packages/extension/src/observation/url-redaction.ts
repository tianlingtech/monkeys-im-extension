const REDACTED = "[REDACTED]";
const CREDENTIAL_NAME = /authorization|cookie|secret|password|credential|apikey|token/;
const AUTH_QUERY_NAMES = new Set([
  "verceljwt", "verceljwe", "xvercelprotectionbypass", "accesskey",
  "signature", "sig", "session", "sessionid", "xamzsignature",
  "xgoogsignature", "oauthsignature",
]);

export function redactUrl(value: string): string {
  const query = value.indexOf("?");
  if (query < 0) return value;
  const fragment = value.indexOf("#");
  if (fragment >= 0 && fragment < query) return value;
  const end = fragment < 0 ? value.length : fragment;
  const safe = value.slice(query + 1, end).split("&").map((part) => {
    const equals = part.indexOf("=");
    if (equals < 0) return part;
    const name = part.slice(0, equals);
    return sensitiveQuery(name) ? `${name}=${REDACTED}` : part;
  }).join("&");
  return value.slice(0, query + 1) + safe + value.slice(end);
}

export function redactTextUrls(value: string): string {
  return value.replace(/https?:\/\/[^\s<>"]+/gi, redactUrl);
}

function sensitiveQuery(raw: string): boolean {
  let name: string;
  try {
    name = decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return true;
  }
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return CREDENTIAL_NAME.test(normalized) || AUTH_QUERY_NAMES.has(normalized)
    || /(^|[-_])key($|[-_])/i.test(name) || normalized.endsWith("accesskey");
}
