import { ToolError } from "../errors.js";

export type BodyUnavailable = {
  state: "unavailable";
  reason: "not_finished" | "expired" | "too_large";
  message: string;
};

export class BodyReadError extends ToolError {
  constructor(
    readonly reason: BodyUnavailable["reason"], message: string,
    options?: ErrorOptions,
  ) {
    super("TOOL_ERROR", message, options);
  }
}

export async function readBodyPart<T>(read: () => T | Promise<T>)
  : Promise<T | BodyUnavailable> {
  try {
    return await read();
  } catch (error) {
    return bodyUnavailable(error);
  }
}

export function bodyUnavailable(error: unknown): BodyUnavailable {
  if (!(error instanceof BodyReadError)) throw error;
  return { state: "unavailable", reason: error.reason, message: error.message };
}

export function bodyLimitError(side: "Request" | "Response") {
  const option = side === "Response" ? "includeBody" : "includeRequestBody";
  return new BodyReadError("too_large", `${side} body exceeds the read limit. ` +
    "The raw CDP string limit is 1048576 UTF-16 code units before decoding " +
    "and output truncation; lowering maxChars does not bypass it. " +
    `Use ${option}=false to omit this body.`);
}

const CDP_FAILURES = [
  ["no_resource", /No resource with given identifier|^No resource$/i],
  ["no_data", /No data found for resource/i],
  ["evicted", /evicted/i],
  ["no_post_data", /No post data|Unable to retrieve.*post data/i],
  ["timeout", /timed? ?out|timeout/i],
  ["disconnected", /detach|disconnect|session.*closed|target.*closed/i],
] as const;

export function expiredBodyError(error: unknown, side: "Request" | "Response") {
  const message = error instanceof Error ? error.message : String(error);
  const category = CDP_FAILURES.find(([, pattern]) => pattern.test(message))?.[0]
    ?? "unknown";
  const method = side === "Response" ? "Network.getResponseBody"
    : "Network.getRequestPostData";
  console.warn("Network body CDP read failed.", { method, category });
  if (category === "unknown" || category === "timeout"
    || category === "disconnected") {
    throw new ToolError("TOOL_ERROR", `${side} body CDP read failed (${category}).`,
      { cause: error });
  }
  const option = side === "Response" ? "includeBody" : "includeRequestBody";
  if (side === "Request" && category === "no_post_data") {
    return new BodyReadError("expired", "Request body is unavailable (no_post_data). "
      + "Chrome reported no post data; the request may have no body or Chrome "
      + "may no longer retain it. Use includeRequestBody=false to omit this body.",
    { cause: error });
  }
  return new BodyReadError("expired", `${side} body is unavailable or expired ` +
    `(${category}). Use ${option}=false to omit this body.`, { cause: error });
}
