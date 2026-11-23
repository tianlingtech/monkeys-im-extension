import { beforeEach, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import { JavascriptExecInputSchema } from "@mie/tool-defs/schemas";

import { createChromeMock } from "./chrome-mock.js";

const input = JavascriptExecInputSchema.parse({ tabId: 3,
  expectedOrigin: "https://example.test", allowUnsafe: true,
  code: 'throw new Error("private-marker");' });

beforeEach(() => vi.resetModules());

function setup(response: unknown) {
  const mock = createChromeMock();
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 3, groupId: 4 }]);
  mock.tabs.get.mockResolvedValue({ id: 3, url: "https://example.test" });
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method !== "Runtime.evaluate") return {};
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("chrome", mock);
  return mock;
}

it("reports the effective budget without exposing script content", async () => {
  setup({ result: { value: { ok: false, error: "SCRIPT_TIMEOUT" } } });
  const { javascriptExec } = await import("../src/tools/javascript-exec.js");
  const error = await javascriptExec(input, 2000).catch((value: Error) => value);
  expect(error).toBeInstanceOf(Error);
  const message = (error as Error).message;
  const timing = JSON.parse(message.slice(message.indexOf("{"),
    message.indexOf("}") + 1));
  expect(timing.effectiveTimeoutMs).toBeGreaterThan(0);
  expect(timing.effectiveTimeoutMs).toBeLessThanOrEqual(1000);
  expect(timing.elapsedMs).toBeGreaterThanOrEqual(0);
  expect(message).toContain("SCRIPT_TIMEOUT.");
  expect(message).toContain("Side effects are not rolled back.");
  expect(message).not.toContain("private-marker");
});

it("preserves CDP failure identity and never retries the script", async () => {
  const mock = setup(new Error("Execution was terminated"));
  const { javascriptExec } = await import("../src/tools/javascript-exec.js");
  await expect(javascriptExec({ ...input, untilTruthyMs: 1000 })).rejects
    .toMatchObject({ code: "TOOL_ERROR", message: expect.stringContaining(
      'Execution was terminated {"effectiveTimeoutMs":5000,"elapsedMs":') });
  expect(mock.debugger.sendCommand.mock.calls.filter(
    ([, method]) => method === "Runtime.evaluate")).toHaveLength(1);
});

it("enforces the documented timeout limits and accepts untilTruthyMs", () => {
  expect(input.timeoutMs).toBe(5000);
  for (const timeoutMs of [0, 15001]) {
    expect(JavascriptExecInputSchema.safeParse({ ...input, timeoutMs }).success)
      .toBe(false);
  }
  expect(JavascriptExecInputSchema.parse({ ...input, timeoutMs: 15000,
    untilTruthyMs: 1000 }).untilTruthyMs).toBe(1000);
});

it("reports serialized UTF-16 size without leaking output or retrying", async () => {
  const mock = setup({});
  const { javascriptExec, javascriptExpression } =
    await import("../src/tools/javascript-exec.js");
  const limited = { ...input, maxChars: 1000, untilTruthyMs: 5000,
    code: 'return "private-marker" + "😀".repeat(600);' };
  const result = await runInNewContext(javascriptExpression(limited), {
    location: { origin: input.expectedOrigin }, setTimeout, clearTimeout,
  });
  expect(result).toMatchObject({ ok: false, error: "OUTPUT_TOO_LARGE",
    outputSize: { effectiveMaxChars: 1000, actualSerializedChars: 1216,
      unit: "UTF-16 code units" } });
  mock.debugger.sendCommand.mockImplementation(async (_target, method) =>
    method === "Runtime.evaluate" ? { result: { value: result } } : {});
  await expect(javascriptExec(limited)).rejects.toMatchObject({
    code: "TOOL_ERROR", message: expect.stringContaining(
      '"effectiveMaxChars":1000,"actualSerializedChars":1216'),
  });
  const error = await javascriptExec(limited).catch((value: Error) => value);
  expect((error as Error).message).toContain("Return selected fields");
  expect((error as Error).message).toContain("Side effects are not rolled back.");
  expect(JSON.stringify(result)).not.toContain("private-marker");
  expect((error as Error).message).not.toContain("private-marker");
  expect(mock.debugger.sendCommand.mock.calls.filter(
    ([, method]) => method === "Runtime.evaluate")).toHaveLength(2);
});

it("accepts output exactly at the serialized size limit", async () => {
  const { javascriptExpression } = await import("../src/tools/javascript-exec.js");
  const result = await runInNewContext(javascriptExpression({ ...input,
    maxChars: 1000, code: 'return "x".repeat(998);' }), {
    location: { origin: input.expectedOrigin }, setTimeout, clearTimeout,
  });
  expect(result.ok).toBe(true);
  expect(result.json).toHaveLength(1000);
});
