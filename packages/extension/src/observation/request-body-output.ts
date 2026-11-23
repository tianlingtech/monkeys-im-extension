import type { BodyUnavailable } from "./body-read-error.js";
import type { BinaryResponseBody } from "./binary-response-body.js";
import { OUTPUT_LIMIT } from "./buffer.js";
import { ToolError } from "../errors.js";
import { type RequestBody, type NetworkBody } from "./network-body.js";
import {
  limitBinaryRequestBody, type BinaryRequestBody,
} from "./binary-request-body.js";
import type { MultipartRequestBody } from "./multipart-body.js";

export type RequestBodyOutput = RequestBody | BinaryRequestBody
  | MultipartRequestBody | BodyUnavailable;

export function formatNetworkBodies(
  details: Record<string, unknown>,
  body: NetworkBody | BinaryResponseBody | BodyUnavailable | undefined,
  requestBody: RequestBodyOutput | undefined,
): { content: string } {
  const multipart = requestBody && "format" in requestBody &&
    requestBody.format === "multipart" ? requestBody : undefined;
  const format = (limit: number, parts: number) => JSON.stringify({ ...details,
    body: body ? ("format" in body || body.state === "unavailable"
      ? body : limitText(body, limit))
      : { state: "omitted" },
    ...(requestBody ? { requestBody: limitRequest(requestBody, limit, parts) } : {}),
  });
  if (format(0, 0).length > OUTPUT_LIMIT) {
    throw new ToolError("TOOL_ERROR", "Network request metadata exceeds the output limit.");
  }
  let partCount = multipart?.parts.length ?? 0;
  if (multipart && format(0, partCount).length > OUTPUT_LIMIT) {
    partCount = fittingBudget(0, partCount,
      (count) => format(0, count).length <= OUTPUT_LIMIT);
  }
  const maximum = Math.max(body && "text" in body ? body.text.length : 0, bodySize(requestBody));
  if (format(maximum, partCount).length <= OUTPUT_LIMIT) {
    return { content: format(maximum, partCount) };
  }
  const limit = fittingBudget(0, maximum,
    (size) => format(size, partCount).length <= OUTPUT_LIMIT);
  return { content: format(limit, partCount) };
}

function fittingBudget(low: number, high: number, fits: (n: number) => boolean) {
  let result = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle)) {
      result = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return result;
}

function bodySize(body: RequestBodyOutput | undefined): number {
  if (!body || (body.state === "absent" || body.state === "unavailable")) return 0;
  if (!("format" in body)) return body.text.length;
  if (body.format === "base64") return body.data.length;
  return body.parts.reduce((size, part) => size +
    (part.kind === "field" ? part.value.length : 0), 0);
}

function limitRequest(body: RequestBodyOutput, limit: number, count: number) {
  if (body.state === "absent" || body.state === "unavailable") return body;
  if (!("format" in body)) return limitText(body, limit);
  if (body.format === "base64") return limitBinaryRequestBody(body, limit);
  return limitMultipart(body, limit, count);
}

function limitMultipart(body: MultipartRequestBody, limit: number, count: number) {
  let remaining = limit;
  const parts = body.parts.slice(0, count).map((part) => {
    if (part.kind === "file") return part;
    const value = part.value.slice(0, remaining);
    remaining -= value.length;
    return { ...part, value, truncated: part.truncated || value.length < part.value.length };
  });
  const omittedParts = body.omittedParts + body.parts.length - parts.length;
  return { ...body, parts, omittedParts, truncated: body.truncated ||
    omittedParts > 0 || parts.some((part) => part.kind === "field" && part.truncated) };
}

function limitText<T extends NetworkBody>(body: T, limit: number): T {
  return { ...body, text: body.text.slice(0, limit),
    truncated: body.truncated || body.text.length > limit };
}
