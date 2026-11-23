import { BodyReadError, bodyUnavailable, expiredBodyError, readBodyPart,
  type BodyUnavailable } from "../observation/body-read-error.js";
import type { z } from "zod";

import type { ReadNetworkRequestInputSchema } from "@mie/tool-defs/schemas";

import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { observationCollector } from "../observation/collector.js";
import { childSessions } from "../observation/child-sessions.js";
import { networkSummary, type NetworkEntry } from "../observation/events.js";
import {
  isTextMime, isRequestTextMime, parseBody, parseRequestBody,
  type NetworkBody,
} from "../observation/network-body.js";
import { parseHeaders } from "../observation/network-headers.js";
import { parseBinaryResponseBody, type BinaryResponseBody }
  from "../observation/binary-response-body.js";
import { parseBinaryRequestBody } from "../observation/binary-request-body.js";
import { parseMultipartRequestBody } from "../observation/multipart-body.js";
import {
  formatNetworkBodies, type RequestBodyOutput,
} from "../observation/request-body-output.js";

export async function readNetworkRequest(
  input: z.infer<typeof ReadNetworkRequestInputSchema>,
): Promise<{ content: string }> {
  const { entry, assertCurrent } = await observationCollector.networkRequest(
    input.tabId, input.requestId, input.sessionId,
  );
  const body = input.includeBody
    ? await readBodyPart(() => responseBody(input, entry)) : undefined;
  const current = assertCurrent();
  const requestBody = input.includeRequestBody
    ? await readBodyPart(() => queryRequestBody(input, current)) : undefined;
  await debuggerManager.isAttached(input.tabId);
  const latest = assertCurrent();
  const parsed = requestBody ? parseBodyPart(input, latest, requestBody) : undefined;
  return input.includeHeaders === false
    ? formatNetworkBodies({ request: networkSummary(latest) }, body, parsed)
    : formatDetails(latest, body, parsed);
}

type QueriedRequestBody = { state: "absent" } | { state: "queried"; raw: unknown };

async function queryRequestBody(
  input: z.infer<typeof ReadNetworkRequestInputSchema>, entry: NetworkEntry,
): Promise<QueriedRequestBody> {
  if (entry.capture?.hasPostData === false) return { state: "absent" };
  const format = input.requestBodyFormat ?? "text";
  const mimeType = entry.capture?.contentType ?? "";
  const unknownPresence = entry.capture !== undefined
    && entry.capture.hasPostData === undefined && !mimeType && format === "text";
  if (!unknownPresence) {
    checkFormat(format, mimeType, entry.capture?.multipartContentType);
  }
  try {
    const params = { requestId: entry.requestId };
    const raw = entry.source ? await debuggerManager.command(
      childSessions.route(input.tabId, entry.source), "Network.getRequestPostData", params,
    ) : await debuggerManager.send(input.tabId, "Network.getRequestPostData", params);
    return { state: "queried", raw };
  } catch (error) {
    throw expiredBodyError(error, "Request");
  }
}

function parseBodyPart(
  input: z.infer<typeof ReadNetworkRequestInputSchema>, entry: NetworkEntry,
  result: QueriedRequestBody | BodyUnavailable,
): RequestBodyOutput {
  if (result.state === "unavailable") return result;
  try {
    return parseQueriedRequestBody(input, entry, result);
  } catch (error) {
    return bodyUnavailable(error);
  }
}

function parseQueriedRequestBody(
  input: z.infer<typeof ReadNetworkRequestInputSchema>, entry: NetworkEntry,
  result: QueriedRequestBody,
): RequestBodyOutput {
  if (result.state === "absent") return result;
  const { raw } = result;
  const format = input.requestBodyFormat ?? "text";
  const mimeType = entry.capture?.contentType ?? "";
  checkFormat(format, mimeType, entry.capture?.multipartContentType);
  if (format === "base64") return parseBinaryRequestBody(raw, input.maxChars);
  if (format === "multipart") {
    return parseMultipartRequestBody(raw, entry.capture!.multipartContentType!,
      input.maxChars);
  }
  return parseRequestBody(raw, mimeType, input.maxChars);
}

function checkFormat(format: string, mimeType: string, multipartType?: string) {
  if (format === "text" && isRequestTextMime(mimeType)) return;
  if (format === "base64" && mimeType && !isRequestTextMime(mimeType)
    && !mimeType.startsWith("multipart/")) return;
  if (format === "multipart" && mimeType === "multipart/form-data" && multipartType) {
    return;
  }
  throw new ToolError("TOOL_ERROR",
    "Request body MIME type is unsupported for the selected format, " +
    "or multipart Content-Type metadata is unavailable.");
}

async function responseBody(
  input: z.infer<typeof ReadNetworkRequestInputSchema>,
  entry: NetworkEntry,
): Promise<NetworkBody | BinaryResponseBody> {
  if (entry.state !== "finished") {
    throw new BodyReadError(
      "not_finished", `Response body is not finished (${entry.state}). ` +
        "Use includeBody=false to read request metadata without the response body.",
    );
  }
  if (entry.method === "HEAD" || entry.status === 204 || entry.status === 205) {
    const empty = { body: "", base64Encoded: false };
    return input.responseBodyFormat === "binary"
      ? await parseBinaryResponseBody(empty, input.prefixBytes)
      : parseBody(empty, input.maxChars);
  }
  if (input.responseBodyFormat !== "binary" && !isTextMime(entry.mimeType ?? "")) {
    throw new ToolError("TOOL_ERROR", "Response body MIME type is not supported.");
  }
  let raw: unknown;
  try {
    const params = { requestId: entry.requestId };
    raw = entry.source ? await debuggerManager.command(
      childSessions.route(input.tabId, entry.source), "Network.getResponseBody", params,
    ) : await debuggerManager.send(input.tabId, "Network.getResponseBody", params);
  } catch (error) {
    throw expiredBodyError(error, "Response");
  }
  return input.responseBodyFormat === "binary"
    ? await parseBinaryResponseBody(raw, input.prefixBytes) : parseBody(raw, input.maxChars);
}

function formatDetails(
  entry: NetworkEntry,
  body: NetworkBody | BinaryResponseBody | BodyUnavailable | undefined,
  requestBody?: RequestBodyOutput,
) {
  const fallback = { source: "base" as const, extraInfo: "pending" as const };
  const details = {
    request: networkSummary(entry),
    requestHeaders: entry.requestHeaders ?? parseHeaders(undefined, fallback),
    responseHeaders: entry.responseHeaders ?? parseHeaders(undefined, fallback),
    scope: (entry.source ? "Associated child session; " : "Main session; ") +
      "Correlated CDP ExtraInfo headers when available, otherwise base events. "
      + "Header maps are bounded and not byte-exact wire headers. "
      + "Correlation budget exhaustion leaves ExtraInfo unavailable until "
      + "detach and a new observation. "
      + "Known authentication fields are redacted; "
      + "arbitrary sensitive data may remain. Bodies are read on demand, not stored. "
      + "Binary bytes are not redacted and only represent data Chrome returned; "
      + "completeness is unknown. Multipart is a partial field view; "
      + "file contents are always omitted.",
  };
  return formatNetworkBodies(details, body, requestBody);
}
