import { z } from "zod";
import { redactUrl, redactTextUrls } from "./url-redaction.js";

import {
  parseHeaders, requestContentType, requestMultipartContentType, type NetworkHeaders,
} from "./network-headers.js";
import type { ChildSource } from "./child-source.js";

export const FIELD_LIMIT = 1024;
const ARGUMENT_LIMIT = 20;
const RequestIdSchema = z.string().min(1).max(FIELD_LIMIT);

const RemoteObjectSchema = z.object({
  type: z.string(),
  value: z.unknown().optional(),
  description: z.string().optional(),
  unserializableValue: z.string().optional(),
});
const CallFrameSchema = z.object({ url: z.string() });
const StackSchema = z.object({ callFrames: z.array(CallFrameSchema) });
const ConsoleSchema = z.object({
  type: z.string(),
  args: z.array(RemoteObjectSchema),
  stackTrace: StackSchema.optional(),
});
const ExceptionSchema = z.object({
  exceptionDetails: z.object({
    text: z.string(),
    url: z.string().optional(),
    exception: RemoteObjectSchema.optional(),
    stackTrace: StackSchema.optional(),
  }),
});
const ResponseSchema = z.object({
  status: z.number().finite(),
  mimeType: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
});
const RequestSchema = z.object({
  requestId: RequestIdSchema,
  request: z.object({ url: z.string(), method: z.string(),
    headers: z.record(z.string(), z.string()).optional(),
    hasPostData: z.boolean().optional() }),
  type: z.string().optional(),
  redirectResponse: ResponseSchema.optional(),
  redirectHasExtraInfo: z.boolean().optional(),
});
const ReceivedSchema = z.object({
  requestId: RequestIdSchema,
  response: ResponseSchema,
  hasExtraInfo: z.boolean().optional(),
});
const FinishedSchema = z.object({ requestId: RequestIdSchema });
const FailedSchema = FinishedSchema.extend({ errorText: z.string() });

export interface ConsoleEntry {
  source?: ChildSource;
  level: string;
  text: string;
  url: string;
  receivedAt: number;
}

export interface NetworkEntry {
  source?: ChildSource;
  requestId: string;
  method: string;
  url: string;
  type: string;
  receivedAt: number;
  finishedAt?: number;
  state: "pending" | "redirected" | "finished" | "failed";
  status?: number;
  mimeType?: string;
  errorText?: string;
  requestHeaders?: NetworkHeaders;
  responseHeaders?: NetworkHeaders;
  capture?: {
    id: string;
    hasPostData?: boolean;
    contentType: string;
    multipartContentType?: string;
  };
}

export function networkSummary(entry: NetworkEntry) {
  const { requestHeaders: _request, responseHeaders: _response,
    capture: _capture, finishedAt, ...summary } = entry;
  return finishedAt === undefined ? summary
    : { ...summary, durationMs: Math.max(0, finishedAt - entry.receivedAt) };
}

export function clip(text: string): string {
  return text.length > FIELD_LIMIT
    ? `${text.slice(0, FIELD_LIMIT - 14)}...[truncated]`
    : text;
}

function remoteText(value: z.infer<typeof RemoteObjectSchema>): string {
  if (value.value === null) {
    return "null";
  }
  if (["string", "number", "boolean"].includes(typeof value.value)) {
    return clip(redactTextUrls(String(value.value)));
  }
  return clip(redactTextUrls(
    value.unserializableValue ?? value.description ?? value.type));
}

export function parseConsole(method: string, params: unknown): ConsoleEntry {
  if (method === "Runtime.consoleAPICalled") {
    const event = ConsoleSchema.parse(params);
    const parts = event.args.slice(0, ARGUMENT_LIMIT).map(remoteText);
    const suffix = event.args.length > ARGUMENT_LIMIT ? " ...[truncated]" : "";
    return {
      level: clip(event.type),
      text: clip(parts.join(" ") + suffix),
      url: clip(redactUrl(event.stackTrace?.callFrames[0]?.url ?? "")),
      receivedAt: Date.now(),
    };
  }
  const { exceptionDetails: details } = ExceptionSchema.parse(params);
  return {
    level: "exception",
    text: clip(details.exception ? remoteText(details.exception)
      : redactTextUrls(details.text)),
    url: clip(redactUrl(details.url ?? details.stackTrace?.callFrames[0]?.url ?? "")),
    receivedAt: Date.now(),
  };
}

export function parseRequest(params: unknown): {
  entry: NetworkEntry;
  redirect?: Partial<NetworkEntry>;
  redirectHasExtraInfo?: boolean;
} {
  const event = RequestSchema.parse(params);
  return {
    entry: {
      requestId: event.requestId,
      method: clip(event.request.method),
      url: clip(redactUrl(event.request.url)),
      type: clip(event.type ?? "Other"),
      receivedAt: Date.now(),
      state: "pending",
      requestHeaders: parseHeaders(event.request.headers, {
        source: "base", extraInfo: "pending",
      }),
      capture: { id: crypto.randomUUID(), hasPostData: event.request.hasPostData,
        contentType: requestContentType(event.request.headers),
        multipartContentType: requestMultipartContentType(event.request.headers) },
    },
    redirect: event.redirectResponse
      ? { ...responseFields(event.redirectResponse), state: "redirected" }
      : undefined,
    redirectHasExtraInfo: event.redirectHasExtraInfo,
  };
}

function responseFields(response: z.infer<typeof ResponseSchema>) {
  return {
    status: response.status,
    mimeType: clip(response.mimeType ?? ""),
    responseHeaders: parseHeaders(response.headers, {
      source: "base", extraInfo: "pending",
    }),
  };
}

export function parseNetworkUpdate(method: string, params: unknown): {
  requestId: string;
  fields: Partial<NetworkEntry>;
  hasExtraInfo?: boolean;
} {
  if (method === "Network.responseReceived") {
    const event = ReceivedSchema.parse(params);
    return {
      requestId: event.requestId,
      fields: responseFields(event.response),
      hasExtraInfo: event.hasExtraInfo,
    };
  }
  if (method === "Network.loadingFailed") {
    const event = FailedSchema.parse(params);
    return {
      requestId: event.requestId,
      fields: { state: "failed", errorText: clip(event.errorText),
        finishedAt: Date.now() },
    };
  }
  const event = FinishedSchema.parse(params);
  return { requestId: event.requestId,
    fields: { state: "finished", finishedAt: Date.now() } };
}
