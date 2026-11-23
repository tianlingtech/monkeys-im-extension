import { z } from "zod";
import { ProfileIdentitySchema, type ProfileIdentity } from "./profiles.js";

import {
  PROTOCOL_VERSION,
  TOOL_DEFS_VERSION,
} from "./protocol.js";

/**
 * Socket schemas preserve unknown fields for additive evolution. Error codes
 * are an open string set. Missing timeout_ms means SOCKET_DEFAULT_TIMEOUT_MS.
 * Client frames flow MCP client -> bridge; server frames flow bridge -> client.
 * Keep tool_request.args and successful tool_response.payload as named-field
 * JSON objects; wrap bare scalars in {value} to allow additive evolution.
 * A sender stricter than the receiver declaration is forward compatible.
 * A sender wider than the receiver gate defeats validation; tighten the sender.
 */
export const SOCKET_DEFAULT_TIMEOUT_MS = 30_000;

const SemverSchema = z.string().regex(/^\d+\.\d+\.\d+$/);

export const SocketHelloFrameSchema = z
  .object({
    type: z.literal("hello"),
    protocol_version: z.literal(PROTOCOL_VERSION),
    bridge_version: SemverSchema,
    tool_defs_version: SemverSchema,
    profile: ProfileIdentitySchema.optional(),
  })
  .passthrough();

export const SocketToolRequestFrameSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("tool_request"),
    tool: z.string().min(1),
    args: z.record(z.string(), z.unknown()),
    timeout_ms: z.number().int().positive().optional(),
    expectedProfile: ProfileIdentitySchema.optional(),
  })
  .passthrough();

const SocketResponseBaseSchema = z.object({
  id: z.string().min(1),
  type: z.literal("tool_response"),
});

export const SocketToolResponseFrameSchema = z.union([
  SocketResponseBaseSchema.extend({
    payload: z.record(z.string(), z.unknown()),
    error: z.never().optional(),
  }).passthrough(),
  SocketResponseBaseSchema.extend({
    error: z
      .object({
        code: z.string().min(1),
        message: z.string().min(1),
      })
      .passthrough(),
    payload: z.never().optional(),
  }).passthrough(),
]);

export const SocketEventFrameSchema = z
  .object({ type: z.literal("event") })
  .passthrough();

export const SocketClientFrameSchema = SocketToolRequestFrameSchema;
export const SocketServerFrameSchema = z.union([
  SocketHelloFrameSchema,
  SocketToolResponseFrameSchema,
  SocketEventFrameSchema,
]);

export type SocketHelloFrame = z.infer<typeof SocketHelloFrameSchema>;
export type SocketToolRequestFrame = z.infer<
  typeof SocketToolRequestFrameSchema
>;
export type SocketToolResponseFrame = z.infer<
  typeof SocketToolResponseFrameSchema
>;
export type SocketEventFrame = z.infer<typeof SocketEventFrameSchema>;
export type SocketClientFrame = z.infer<typeof SocketClientFrameSchema>;
export type SocketServerFrame = z.infer<typeof SocketServerFrameSchema>;

export function createSocketHelloFrame(
  bridgeVersion: string, profile?: ProfileIdentity,
): SocketHelloFrame {
  return SocketHelloFrameSchema.parse({
    type: "hello",
    protocol_version: PROTOCOL_VERSION,
    bridge_version: bridgeVersion,
    tool_defs_version: TOOL_DEFS_VERSION,
    ...(profile ? { profile } : {}),
  });
}
