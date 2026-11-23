import { expect, it } from "vitest";
import { JavascriptExecInputSchema, TabsCloseInputSchema, TabsContextInputSchema,
  ComputerInputSchema, SetViewportInputSchema, WaitForInputSchema,
  ReadNetworkRequestInputSchema } from "../src/schemas.js";

it("requires explicit unsafe execution and an exact HTTP origin", () => {
  const input = { tabId: 1, expectedOrigin: "https://example.test",
    allowUnsafe: true, code: "return 1;" };
  expect(JavascriptExecInputSchema.parse(input).timeoutMs).toBe(5000);
  for (const patch of [{ allowUnsafe: false }, { allowUnsafe: undefined },
    { expectedOrigin: "https://example.test/" }, { timeoutMs: 15001 },
    { maxChars: 50001 }]) {
    expect(JavascriptExecInputSchema.safeParse({ ...input, ...patch }).success).toBe(false);
  }
});

it("requires session identity for mineOnly and constrains screenshot options", () => {
  const sessionId = "b2e83fcb-4878-4c63-9aee-871f7fa56703";
  expect(TabsCloseInputSchema.safeParse({ mineOnly: true }).success).toBe(false);
  expect(TabsContextInputSchema.safeParse({ mineOnly: true }).success).toBe(false);
  expect(TabsCloseInputSchema.safeParse({ mineOnly: true, sessionId }).success).toBe(true);
  const input = { tabId: 1, action: "screenshot" };
  for (const patch of [{ quality: 50 }, { scale: 0 }, { scale: 2 },
    { format: "png", quality: 50 }, { clickCount: 2 }, { toCoordinate: [1, 2] }]) {
    expect(ComputerInputSchema.safeParse({ ...input, ...patch }).success).toBe(false);
  }
  expect(ComputerInputSchema.safeParse({ ...input, format: "jpeg", quality: 50,
    scale: 0.5, clip: { x: 0, y: 0, width: 100, height: 100 } }).success).toBe(true);
});

it("rejects mixed wait targets and allows color-only emulation", () => {
  const base = { tabId: 1, state: "visible", timeoutMs: 1000 };
  expect(WaitForInputSchema.safeParse({ ...base, role: "button", name: "Save" })
    .success).toBe(true);
  for (const patch of [{ role: "button", selector: "button" },
    { state: "network_idle", selector: "a" }, { role: "button", idleMs: 100 }]) {
    expect(WaitForInputSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  }
  expect(SetViewportInputSchema.safeParse({ tabId: 1, colorScheme: "dark" }).success)
    .toBe(true);
  expect(SetViewportInputSchema.safeParse({ tabId: 1, reset: true, colorScheme: "dark" })
    .success).toBe(false);
  expect(ReadNetworkRequestInputSchema.safeParse({ tabId: 1, requestId: "r",
    prefixBytes: 1 }).success).toBe(false);
});

it("allows wait_for timeouts up to five minutes", () => {
  const wait = { tabId: 1, state: "url", expected: "https://a.test/" };
  expect(WaitForInputSchema.safeParse({ ...wait, timeoutMs: 300_000 }).success)
    .toBe(true);
  expect(WaitForInputSchema.safeParse({ ...wait, timeoutMs: 300_001 }).success)
    .toBe(false);
});

it("bounds javascript_exec untilTruthyMs to five minutes", () => {
  const exec = { tabId: 1, expectedOrigin: "https://a.test", allowUnsafe: true,
    code: "return 1;" };
  expect(JavascriptExecInputSchema.safeParse({ ...exec, untilTruthyMs: 300_000 })
    .success).toBe(true);
  expect(JavascriptExecInputSchema.safeParse({ ...exec, untilTruthyMs: 300_001 })
    .success).toBe(false);
});
