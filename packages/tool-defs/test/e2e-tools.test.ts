import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ComputerInputSchema, HoverInputSchema, InspectElementInputSchema,
  SetViewportInputSchema, WaitForInputSchema, RequestInputSchema,
  E2E_TOOL_DEFINITIONS } from "../src/schemas.js";

it("exports flat MCP schemas for every new tool", () => {
  for (const tool of E2E_TOOL_DEFINITIONS) {
    expect(z.toJSONSchema(tool.inputSchema, { io: "input" }).type).toBe("object");
  }
});

it("preserves profile and scoped references while rejecting raw script fields", () => {
  for (const schema of [HoverInputSchema, InspectElementInputSchema]) {
    const args = { profile: "work", tabId: 5, frameId: "child", backendNodeId: 8 };
    expect(schema.parse(args)).toEqual(args);
    expect(schema.safeParse({ ...args, script: "alert(1)" }).success).toBe(false);
  }
});

it("validates reset, dimensions and screenshot-only file options", () => {
  expect(SetViewportInputSchema.parse({ tabId: 1, reset: true })).toEqual({
    tabId: 1, reset: true,
  });
  for (const args of [{}, { width: 320 }, { reset: true, width: 320 },
    { width: 320, height: 0 }, { width: 320, height: 600, deviceScaleFactor: 10 }]) {
    expect(SetViewportInputSchema.safeParse({ tabId: 1, ...args }).success).toBe(false);
  }
  expect(ComputerInputSchema.safeParse({ tabId: 1, action: "screenshot",
    savePath: "evidence.png", overwrite: false }).success).toBe(true);
  for (const args of [{ action: "screenshot", overwrite: false },
    { action: "screenshot", savePath: "bad\0.png" },
    { action: "click", backendNodeId: 1, savePath: "a.png" }]) {
    expect(ComputerInputSchema.safeParse({ tabId: 1, ...args }).success).toBe(false);
  }
});

it("validates wait target and matching combinations", () => {
  expect(WaitForInputSchema.safeParse({ tabId: 1, state: "url", timeoutMs: 0,
    expected: "/done", match: "contains" }).success).toBe(true);
  expect(WaitForInputSchema.safeParse({ tabId: 1, state: "hidden", timeoutMs: 50,
    selector: "#loading" }).success).toBe(true);
  for (const args of [{ state: "url", expected: "x", selector: "div" },
    { state: "visible" }, { state: "text", selector: "div" },
    { state: "enabled", selector: "input", expected: "true" },
    { state: "visible", selector: "div", backendNodeId: 1 },
    { state: "url", expected: "x", frameId: "f" }]) {
    expect(WaitForInputSchema.safeParse({ tabId: 1, timeoutMs: 5, ...args })
      .success).toBe(false);
  }
});

describe("same-origin request boundary", () => {
  const base = { tabId: 1, expectedOrigin: "https://example.com", url: "/api" };
  it("requires explicit write consent and body media type", () => {
    for (const args of [{ method: "POST" }, { method: "GET", body: "x" },
      { method: "POST", allowWrite: true, body: "x" }, { headers: { Cookie: "x" } }]) {
      expect(RequestInputSchema.safeParse({ ...base, ...args }).success).toBe(false);
    }
    expect(RequestInputSchema.parse({ ...base, method: "POST", allowWrite: true,
      body: "{}", contentType: "application/json" }).method).toBe("POST");
  });
  it("rejects cross-origin URLs, credentials and noncanonical expected origins", () => {
    for (const url of ["//other.test/api", "https://example.com@other.test/",
      "https://u:p@example.com/", "data:text/plain,abc", "http://example.com/"]) {
      expect(RequestInputSchema.safeParse({ ...base, url }).success).toBe(false);
    }
    for (const expectedOrigin of ["https://example.com/", "file://", "null"]) {
      expect(RequestInputSchema.safeParse({ ...base, expectedOrigin }).success)
        .toBe(false);
    }
  });
});

it("bounds binary request summaries and rejects text-mode prefix requests", () => {
  const base = { tabId: 1, expectedOrigin: "https://example.com", url: "/file" };
  expect(RequestInputSchema.parse({ ...base, responseBodyFormat: "binary",
    prefixBytes: 256 }).maxBytes).toBe(20000);
  for (const args of [{ prefixBytes: 1 }, { responseBodyFormat: "text", prefixBytes: 0 },
    { responseBodyFormat: "binary", prefixBytes: 257 },
    { responseBodyFormat: "binary", prefixBytes: -1 }, { maxBytes: 50001 }]) {
    expect(RequestInputSchema.safeParse({ ...base, ...args }).success).toBe(false);
  }
});
