import { z } from "zod";
import type { RequestInputSchema } from "@mie/tool-defs/schemas";
import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { redactJson } from "../observation/json-redaction.js";
import { redactCredentials } from "../observation/network-headers.js";
import { withPageScope, evaluationValue } from "./element-inspection.js";
import { parseBinaryResponseBody } from "../observation/binary-response-body.js";
import { requestInPage, readRequestResponse } from "./same-origin-request-page.js";
import { readHashResponse } from "./request-hash-page.js";

declare const __MIE_SHA256_FACTORY__: string;

const HashResponseSchema = z.object({
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string().max(1000)),
  bytesRead: z.number().int().min(0).max(64 * 1024 * 1024),
  responseBodyFormat: z.literal("hashOnly"), complete: z.boolean(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  termination: z.enum(["eof", "byte-limit", "timeout", "read-error"]),
}).strict().refine((value) => value.complete
  ? value.termination === "eof" && value.sha256 !== null
  : value.termination !== "eof" && value.sha256 === null,
"Hash completion and digest are inconsistent.");

const ResponseBase = z.object({ status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string().max(1000)),
  bytesRead: z.number().int().min(0).max(50_000), truncated: z.boolean() });
const ResultSchema = z.union([
  HashResponseSchema,
  z.object({ code: z.literal("REDIRECT_NOT_FOLLOWED"),
    status: z.null(), location: z.null(), redirectFollowed: z.literal(false) }),
  ResponseBase.extend({ responseBodyFormat: z.literal("binary"),
    encoded: z.string().max(66_668) }),
  z.object({ error: z.enum(["ORIGIN_MISMATCH", "WRITE_NOT_ALLOWED",
    "BODY_TOO_LARGE", "REQUEST_TIMEOUT", "REQUEST_FAILED"]) }),
  ResponseBase.extend({ body: z.string().max(50_000),
    bodyOmitted: z.string().optional() }),
]);

export async function sameOriginRequest(
  input: z.infer<typeof RequestInputSchema>, budgetMs = 30_000,
) {
  return await withPageScope(input.tabId, undefined, async (scope) => {
    const options = { ...input,
      timeoutMs: Math.min(input.timeoutMs, Math.max(1, budgetMs - 1000)) };
    const hashFactory = input.responseBodyFormat === "hashOnly"
      ? __MIE_SHA256_FACTORY__ : "undefined";
    const raw = await debuggerManager.command(scope.target, "Runtime.evaluate", {
      contextId: scope.contextId, awaitPromise: true, returnByValue: true,
      expression: `(${requestInPage.toString()})(${JSON.stringify(options)},` +
        `${readRequestResponse.toString()},${readHashResponse.toString()},` +
        `${hashFactory})`,
    });
    return await formatRequestResult(evaluationValue(raw), input);
  });
}

export async function formatRequestResult(
  raw: unknown, input: Pick<z.infer<typeof RequestInputSchema>, "method" | "prefixBytes">,
) {
  const result = ResultSchema.parse(raw);
  if ("error" in result) {
    throw new ToolError("TOOL_ERROR", requestErrorMessage(result.error, input.method));
  }
  if ("code" in result) return { content: JSON.stringify({ ...result,
    method: input.method, detailsUnavailable: "opaque-redirect" }) };
  const headers = Object.fromEntries(Object.entries(result.headers)
    .map(([key, value]) => [key, redactCredentials(value)]));
  if ("responseBodyFormat" in result && result.responseBodyFormat === "hashOnly") {
    return { content: JSON.stringify({ ...result, headers, method: input.method }) };
  }
  if ("responseBodyFormat" in result) {
    const { encoded, ...metadata } = result;
    const summary = await parseBinaryResponseBody(
      { body: encoded, base64Encoded: true }, input.prefixBytes,
    );
    if (summary.byteLength !== result.bytesRead) {
      throw new ToolError("TOOL_ERROR", "Binary response length is inconsistent.");
    }
    return { content: JSON.stringify({ ...metadata, headers, method: input.method,
      sha256: result.truncated ? null : summary.sha256,
      prefixHex: summary.prefixHex, prefixBytes: summary.prefixBytes,
      redactionScope: "headers-only; binary-prefix-not-redacted" }) };
  }
  const json = /\bjson\b/i.test(result.headers["content-type"] ?? "");
  const omit = result.truncated && json;
  const safe = json ? redactJson(omit ? "" : result.body)
    : { text: redactCredentials(result.body), redacted: false };
  const body = safe.text;
  return { content: JSON.stringify({ ...result, body,
    ...(omit ? { bodyOmitted: "truncated-json" } : {}),
    headers,
    redacted: omit || safe.redacted || body !== result.body,
    redactionScope: "known-credentials-only", method: input.method,
  }) };
}

export function requestErrorMessage(error: string, method: string): string {
  if (!["REQUEST_TIMEOUT", "REQUEST_FAILED"].includes(error)) return `${error}.`;
  const reason = error === "REQUEST_TIMEOUT" ? "Request timed out."
    : "Fetch or response reading failed; no usable response was obtained.";
  const effect = ["GET", "HEAD"].includes(method) ? "No automatic retry."
    : "No automatic retry; the server may have received the write request.";
  return `${error}. ${reason} ${effect}`;
}
