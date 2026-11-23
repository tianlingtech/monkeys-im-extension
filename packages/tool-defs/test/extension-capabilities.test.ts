import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { RE2JS } from "re2js";

import {
  ComputerInputSchema, FindInputSchema, FormInputInputSchema,
  GetPageTextInputSchema, PreparedFileInputInputSchema, ReadPageInputSchema,
  ReadConsoleMessagesInputSchema, ReadNetworkRequestsInputSchema,
  SetInputFilesInputSchema, observationPattern,
} from "../src/schemas.js";

describe("frame selection contract", () => {
  const inputs = [
    [ReadPageInputSchema, { tabId: 1 }],
    [FindInputSchema, { tabId: 1, query: "save" }],
    [FormInputInputSchema, { tabId: 1, backendNodeId: 3, value: "text" }],
    [SetInputFilesInputSchema, { tabId: 1, backendNodeId: 3, files: [] }],
    [ComputerInputSchema, { tabId: 1, action: "click", backendNodeId: 3 }],
  ] as const;

  it("accepts bounded optional frame identities and keeps wire optional", () => {
    for (const [schema, input] of inputs) {
      expect(schema.parse({ ...input, frameId: "frame-1" })).toMatchObject({
        frameId: "frame-1",
      });
      for (const frameId of ["", "x".repeat(257), 1, null]) {
        expect(schema.safeParse({ ...input, frameId }).success).toBe(false);
      }
      expect(z.toJSONSchema(schema, { io: "input" }).required)
        .not.toContain("frameId");
    }
    expect(GetPageTextInputSchema.safeParse({ tabId: 1, frameId: "f" }).success)
      .toBe(false);
  });

  it("restricts frame selection to ref clicks and preserves prepared file metadata", () => {
    for (const action of ["type", "key", "scroll", "wait", "screenshot"]) {
      expect(ComputerInputSchema.safeParse({ tabId: 1, action, frameId: "f",
        text: "a", key: "Enter", direction: "down", distance: 1,
        milliseconds: 1 }).success).toBe(false);
    }
    expect(ComputerInputSchema.safeParse({ tabId: 1, action: "click",
      frameId: "f", coordinate: [1, 1] }).success).toBe(false);
    expect(PreparedFileInputInputSchema.parse({ tabId: 1, frameId: "f",
      backendNodeId: 3, files: [], verifiedFiles: [] })).toMatchObject({ frameId: "f" });
  });
});

describe("bounded RE2 observation contract", () => {
  it("enforces compiled complexity and rejects oversize before compiling", () => {
    for (const [schema, key] of [[ReadConsoleMessagesInputSchema, "pattern"],
      [ReadNetworkRequestsInputSchema, "urlPattern"]] as const) {
      expect(schema.safeParse({ tabId: 1, patternMode: "regex",
        [key]: "x{126}" }).success).toBe(true);
      expect(schema.safeParse({ tabId: 1, patternMode: "regex",
        [key]: "x{127}" }).success).toBe(false);
      const spy = vi.spyOn(RE2JS, "compile");
      try {
        expect(schema.safeParse({ tabId: 1, patternMode: "regex",
          [key]: "x".repeat(2_000_000) }).success).toBe(false);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    }
    expect(() => observationPattern("(?:" + "a?".repeat(90) + "){1000}[0-9]",
      "regex", true)).toThrow("compiled size limit");
  });

  it("keeps substring as default and treats old metacharacters literally", () => {
    expect(observationPattern("[.*", undefined, true)("before [.* after")).toBe(true);
    expect(ReadConsoleMessagesInputSchema.parse({ tabId: 1 }))
      .not.toHaveProperty("patternMode");
    expect(observationPattern("Alpha", "substring", false)("alpha")).toBe(false);
  });

  it("validates RE2 syntax and requires the relevant pattern at the boundary", () => {
    for (const [schema, key] of [[ReadConsoleMessagesInputSchema, "pattern"],
      [ReadNetworkRequestsInputSchema, "urlPattern"]] as const) {
      for (const pattern of [undefined, "[", "(?=x)", "(x)\\1", "x".repeat(201),
        "(?i)(?:[a-z]?){1000}[0-9]"]) {
        expect(schema.safeParse({ tabId: 1, patternMode: "regex",
          [key]: pattern }).success).toBe(false);
      }
      expect(schema.parse({ tabId: 1, patternMode: "regex", [key]: "^a[0-9]+$" }))
        .toMatchObject({ patternMode: "regex" });
      expect(schema.safeParse({ tabId: 1, patternMode: "regex",
        [key]: "ok", flags: "i" }).success).toBe(false);
    }
  });

  it("supports anchors, classes, alternation, Unicode and deliberate inline flags", () => {
    const test = observationPattern("^(错误|warn)[0-9]+$", "regex", true);
    expect(test("WARN42")).toBe(true);
    expect(test("错误2")).toBe(true);
    expect(test("prefix warn2")).toBe(false);
    expect(observationPattern("^API$", "regex", false)("api")).toBe(false);
    expect(observationPattern("(?i)^API$", "regex", false)("api")).toBe(true);
    expect(observationPattern("(?-i)^API$", "regex", true)("api")).toBe(false);
  });

  it("handles nested repetition without native backtracking and has no lastIndex", () => {
    const test = observationPattern("^(a+)+$", "regex", false);
    expect(test("a".repeat(50_000) + "!")).toBe(false);
    expect(test("aaa")).toBe(true);
    expect(test("aaa")).toBe(true);
  });
});
