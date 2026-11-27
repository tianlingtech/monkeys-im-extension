import { z } from "zod";
import { ProfileRegisterFrameSchema, ProfileStatusFrameSchema } from "./profiles.js";
import { ScreenshotDiagnosticMetadataSchema } from "./screenshot-diagnostics.js";

// Deprecated compatibility entrypoint. New code should import protocol frames
// from ./native-protocol or ./socket-protocol. These exports remain supported.
export const PROTOCOL_VERSION = 1 as const;
export const TOOL_DEFS_VERSION = "0.31.1" as const;

export const ERROR_CODES = [
  "BRIDGE_NOT_RUNNING",
  "NOT_SENT",
  "SENT_LINK_LOST",
  "TIMEOUT",
  "TAB_GONE",
  "TOOL_ERROR",
  "INVALID_SECRET_SOURCE",
  "SECRET_TARGET_MISMATCH",
  "SECRET_INPUT_FAILED",
  "PROFILE_NOT_FOUND",
  "PROFILE_OFFLINE",
  "PROFILE_CONFLICT",
  "PROFILE_IDENTITY_MISMATCH",
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ToolRequestFrameSchema = z.object({
  id: z.string().min(1),
  type: z.literal("tool_request"),
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
  timeout_ms: z.number().int().positive().optional(),
});

const ToolResponseBaseSchema = z.object({
  id: z.string().min(1),
  type: z.literal("tool_response"),
});

export const ToolResponseFrameSchema = z.union([
  ToolResponseBaseSchema.extend({
    payload: z.record(z.string(), z.unknown()),
  }).strict(),
  ToolResponseBaseSchema.extend({
    error: z.object({
      code: ErrorCodeSchema,
      message: z.string().min(1),
      data: ScreenshotDiagnosticMetadataSchema
        .catch({ diagnosticStatus: "unavailable" }).optional(),
    }),
  }).strict(),
]);

export const HeartbeatFrameSchema = z.object({
  type: z.literal("heartbeat"),
  timestamp: z.number().optional(),
});

export const CDP_COMMANDS = [
  "chrome.debugger.attach",
  "chrome.debugger.detach",
  "chrome.debugger.sendCommand",
  "chrome.tabs.create",
  "chrome.tabs.remove",
] as const;

export const CDP_EVENTS = [
  "chrome.debugger.onEvent",
  "chrome.debugger.onDetach",
  "chrome.tabs.onCreated",
  "chrome.tabs.onRemoved",
] as const;

export const CdpCommandFrameSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("cdp_command"),
    command: z.enum(CDP_COMMANDS),
    params: z.record(z.string(), z.unknown()),
  })
  .strict();

const CdpResultBaseSchema = z.object({
  id: z.string().min(1),
  type: z.literal("cdp_result"),
});

export const CdpResultFrameSchema = z.union([
  CdpResultBaseSchema.extend({
    payload: z.record(z.string(), z.unknown()),
  }).strict(),
  CdpResultBaseSchema.extend({
    error: z.object({ message: z.string().min(1) }).strict(),
  }).strict(),
]);

export const CdpEventFrameSchema = z
  .object({
    type: z.literal("cdp_event"),
    event: z.enum(CDP_EVENTS),
    params: z.record(z.string(), z.unknown()),
  })
  .strict();

export const RelayStateFrameSchema = z
  .object({
    type: z.literal("relay_state"),
    connected: z.boolean(),
  })
  .strict();

export const NativeIncomingFrameSchema = z.union([
  ProfileRegisterFrameSchema,
  ToolResponseFrameSchema,
  HeartbeatFrameSchema,
  CdpResultFrameSchema,
  CdpEventFrameSchema,
]);

export const NativeOutgoingFrameSchema = z.union([
  ProfileStatusFrameSchema,
  z.object({ type: z.literal("profile_name_taken") }).strict(),
  ToolRequestFrameSchema,
  CdpCommandFrameSchema,
  RelayStateFrameSchema,
]);

export type ToolRequestFrame = z.infer<typeof ToolRequestFrameSchema>;
export type ToolResponseFrame = z.infer<typeof ToolResponseFrameSchema>;
export type NativeIncomingFrame = z.infer<typeof NativeIncomingFrameSchema>;
export type NativeOutgoingFrame = z.infer<typeof NativeOutgoingFrameSchema>;
export type CdpCommandFrame = z.infer<typeof CdpCommandFrameSchema>;
export type CdpResultFrame = z.infer<typeof CdpResultFrameSchema>;
export type CdpEventFrame = z.infer<typeof CdpEventFrameSchema>;
export type RelayStateFrame = z.infer<typeof RelayStateFrameSchema>;
