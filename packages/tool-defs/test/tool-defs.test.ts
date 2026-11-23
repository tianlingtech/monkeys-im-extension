import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  COMPUTER_ACTIONS,
  ComputerInputSchema,
  ERROR_CODES,
  NavigateInputSchema,
  PROTOCOL_VERSION,
  TOOL_DEFINITIONS,
  TOOL_DEFS_VERSION,
  getBridgeSocketPath,
} from "../src/index.js";

describe("tool definitions", () => {
  it("exports every named P0 and P1 tool", () => {
    expect(TOOL_DEFINITIONS.map(({ name }) => name)).toEqual([
      "tabs_context",
      "tabs_create",
      "tabs_close",
      "navigate",
      "computer",
      "read_page",
      "get_page_text",
      "find",
      "form_input",
      "read_console_messages",
      "read_network_requests",
      "read_network_request",
      "set_input_files",
      "observation_history",
      "set_password_from_file",
      "profiles_list",
      "javascript_exec",
      "hover",
      "set_viewport",
      "inspect_element",
      "wait_for",
      "request",
      "profiles_launch",
      "screenshot_diagnostics",
      "graphics_diagnostics",
      "cookies_list",
    ]);
  });

  it("validates navigate inputs", () => {
    expect(
      NavigateInputSchema.parse({ url: "https://example.com", tabId: 1 }),
    ).toEqual({
      url: "https://example.com",
      tabId: 1,
      waitUntil: "load",
    });
    expect(() =>
      NavigateInputSchema.parse({ url: 123, tabId: 1 }),
    ).toThrow();
  });

  it("validates computer inputs per action on a flat object", () => {
    expect(
      ComputerInputSchema.parse({ tabId: 1, action: "click", backendNodeId: 7 }),
    ).toMatchObject({ action: "click", backendNodeId: 7 });
    expect(
      ComputerInputSchema.safeParse({ tabId: 1, action: "type" }).success,
    ).toBe(false);
    expect(
      ComputerInputSchema.safeParse({ tabId: 1, action: "scroll", direction: "down" })
        .success,
    ).toBe(false);
    expect(
      ComputerInputSchema.safeParse({
        tabId: 1,
        action: "click",
        coordinate: [1, 2],
        backendNodeId: 7,
      }).success,
    ).toBe(false);
    expect(ComputerInputSchema.safeParse({ tabId: 1, action: "zoom" }).success).toBe(
      false,
    );
  });

  it("derives a computer JSON schema that lists every action", () => {
    const schema = z.toJSONSchema(ComputerInputSchema) as {
      anyOf?: unknown;
      properties?: { action?: { enum?: string[] } };
    };
    expect(schema.anyOf).toBeUndefined();
    expect(schema.properties?.action?.enum).toEqual([...COMPUTER_ACTIONS]);
  });

  it("accepts bounded key holds only for the key action", () => {
    const base = { tabId: 1, action: "key", key: "ArrowRight" };
    for (const holdMs of [0, 120, 1000]) {
      expect(ComputerInputSchema.parse({ ...base, holdMs })).toMatchObject({ holdMs });
    }
    for (const holdMs of [-1, 0.5, 1001, "120"]) {
      expect(ComputerInputSchema.safeParse({ ...base, holdMs }).success).toBe(false);
    }
    expect(ComputerInputSchema.safeParse({
      tabId: 1, action: "wait", milliseconds: 10, holdMs: 100,
    }).success).toBe(false);
  });

  it("exports the complete protocol contract", () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(ERROR_CODES).toEqual([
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
    ]);
    expect(getBridgeSocketPath({ tmpDir: "/tmp", uid: 42 })).toBe(
      "/tmp/mie-bridge/42/bridge.sock",
    );
  });

  it("keeps the runtime version equal to the package version", async () => {
    const packageJson = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(TOOL_DEFS_VERSION).toBe(packageJson.version);
  });
});
