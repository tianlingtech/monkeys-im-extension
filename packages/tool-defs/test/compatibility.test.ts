import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ComputerInputSchema,
  TOOL_DEFINITIONS,
} from "../src/schemas.js";
import {
  ERROR_CODES,
  ErrorCodeSchema,
  PROTOCOL_VERSION,
  TOOL_DEFS_VERSION,
  ToolRequestFrameSchema,
} from "../src/protocol.js";
import { NativeIncomingFrameSchema } from "../src/native-protocol.js";
import {
  SOCKET_DEFAULT_TIMEOUT_MS,
  SocketHelloFrameSchema,
  SocketClientFrameSchema,
  SocketEventFrameSchema,
  SocketServerFrameSchema,
  SocketToolRequestFrameSchema,
  SocketToolResponseFrameSchema,
} from "../src/socket-protocol.js";

import * as socketExports from "../src/socket-protocol.js";

const SOCKET_SCHEMA_HASHES = {
  SocketHelloFrameSchema:
    "6c0585cc5dd4a5af9ae0298d18ffa03670b5b7ae2e04f7ec07d0f7f8e2006d0a",
  SocketToolRequestFrameSchema:
    "363b80cb6120101f8c2fbbbad3dca194de9f948121465fdb8bede40a7ac4e851",
  SocketToolResponseFrameSchema:
    "742fcd8962d4623236c12e39d125d4084df429f4d57bed8a02759d43bd92ef9d",
  SocketEventFrameSchema:
    "a0a19844753011a3d9bc6fe60db92dc56ef483d11ea4f5509757c800d047954b",
  SocketClientFrameSchema:
    "363b80cb6120101f8c2fbbbad3dca194de9f948121465fdb8bede40a7ac4e851",
  SocketServerFrameSchema:
    "b5edd4f78a1c885415a8f9a4309a33ca32f4f535751b1c3f6220f5a0f4a620bd",
} as const;

describe("protocol entrypoint compatibility", () => {
  it("keeps existing schemas and constants imports intact", () => {
    const protocolVersion: 1 = PROTOCOL_VERSION;
    expect(protocolVersion).toBe(1);
    expect(TOOL_DEFS_VERSION).toBe("0.31.0");
    expect(ERROR_CODES).toHaveLength(13);
    expect(ErrorCodeSchema.parse("TIMEOUT")).toBe("TIMEOUT");
    expect(TOOL_DEFINITIONS).toHaveLength(26);
    expect(
      ToolRequestFrameSchema.parse({
        id: "1",
        type: "tool_request",
        tool: "tabs_context",
        args: {},
      }),
    ).toMatchObject({ id: "1" });
    expect(
      NativeIncomingFrameSchema.parse({ type: "heartbeat" }),
    ).toEqual({ type: "heartbeat" });
  });

  it("exports additive package subpaths", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as { exports: Record<string, unknown> };
    expect(Object.keys(packageJson.exports)).toEqual(
      expect.arrayContaining([
        "./protocol",
        "./schemas",
        "./native-protocol",
        "./socket-protocol",
      ]),
    );
  });

  it("loads the built public subpaths used by file dependencies", async () => {
    const [schemas, protocol, nativeProtocol, socketProtocol] = await Promise.all([
      import("@mie/tool-defs/schemas"),
      import("@mie/tool-defs/protocol"),
      import("@mie/tool-defs/native-protocol"),
      import("@mie/tool-defs/socket-protocol"),
    ]);
    expect(schemas.TOOL_DEFINITIONS).toHaveLength(26);
    expect(protocol.PROTOCOL_VERSION).toBe(1);
    expect(nativeProtocol.NativeIncomingFrameSchema).toBeDefined();
    expect(socketProtocol.SocketHelloFrameSchema).toBeDefined();
  });

  it("accepts additive hello fields and open socket error codes", () => {
    expect(
      SocketHelloFrameSchema.parse({
        type: "hello",
        protocol_version: 1,
        bridge_version: "0.1.0",
        tool_defs_version: "0.2.0",
        future_capability: true,
      }),
    ).toMatchObject({ future_capability: true });
    expect(
      SocketToolResponseFrameSchema.parse({
        id: "1",
        type: "tool_response",
        error: { code: "FUTURE_ERROR", message: "Future failure." },
        future_field: 1,
      }),
    ).toMatchObject({
      error: { code: "FUTURE_ERROR" },
      future_field: 1,
    });
  });

  it("keeps socket response payload and error mutually exclusive", () => {
    expect(
      SocketToolResponseFrameSchema.safeParse({
        id: "1",
        type: "tool_response",
        payload: {},
        error: { code: "TOOL_ERROR", message: "Failure." },
      }).success,
    ).toBe(false);
  });

  it("documents the optional socket timeout default", () => {
    const request = SocketToolRequestFrameSchema.parse({
      id: "1",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
    });
    expect(request.timeout_ms).toBeUndefined();
    expect(SOCKET_DEFAULT_TIMEOUT_MS).toBe(30_000);
  });

  it("keeps the 0.4.0 socket export names", () => {
    expect(Object.keys(socketExports).sort()).toEqual([
      "SOCKET_DEFAULT_TIMEOUT_MS",
      "SocketClientFrameSchema",
      "SocketEventFrameSchema",
      "SocketHelloFrameSchema",
      "SocketServerFrameSchema",
      "SocketToolRequestFrameSchema",
      "SocketToolResponseFrameSchema",
      "createSocketHelloFrame",
    ]);
  });

  it("preserves legacy socket shapes apart from optional profile fields", () => {
    const legacyHello = SocketHelloFrameSchema.omit({ profile: true });
    const legacyRequest = SocketToolRequestFrameSchema.omit({ expectedProfile: true });
    const schemas = {
      SocketHelloFrameSchema: legacyHello,
      SocketToolRequestFrameSchema: legacyRequest,
      SocketToolResponseFrameSchema,
      SocketEventFrameSchema,
      SocketClientFrameSchema: legacyRequest,
      SocketServerFrameSchema: z.union([
        legacyHello, SocketToolResponseFrameSchema, SocketEventFrameSchema,
      ]),
    };
    for (const [name, schema] of Object.entries(schemas)) {
      const json = JSON.stringify(z.toJSONSchema(schema));
      const hash = createHash("sha256").update(json).digest("hex");
      expect(hash, name).toBe(
        SOCKET_SCHEMA_HASHES[name as keyof typeof SOCKET_SCHEMA_HASHES],
      );
    }
  });

  it("rejects computer type text above 65536 characters", () => {
    const result = ComputerInputSchema.safeParse({
      action: "type",
      tabId: 1,
      text: "x".repeat(70_000),
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toContain("text");
    }
  });
});
