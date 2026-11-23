import { beforeEach, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

const input = { tabId: 3, expectedOrigin: "https://example.test",
  allowUnsafe: true as const, code: "return window.done;", timeoutMs: 5000,
  maxChars: 20_000 };

function setup(results: string[]) {
  const mock = createChromeMock();
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 3, groupId: 4 }]);
  mock.tabs.get.mockResolvedValue({ id: 3, url: "https://example.test/page" });
  let runs = 0;
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method !== "Runtime.evaluate") return {};
    const json = results[Math.min(runs, results.length - 1)]!;
    runs += 1;
    return { result: { value: { ok: true, json } } };
  });
  vi.stubGlobal("chrome", mock);
  return () => runs;
}

beforeEach(() => { vi.resetModules(); });

it("re-runs code until it returns a truthy value", async () => {
  const runs = setup(["null", "0", '{"status":"done"}']);
  const { javascriptExec } = await import("../src/tools/javascript-exec.js");

  const result = JSON.parse((await javascriptExec(
    { ...input, untilTruthyMs: 10_000 })).content);

  expect(result).toMatchObject({ value: { status: "done" }, matched: true,
    timedOut: false, redacted: false, world: "MAIN" });
  expect(result.elapsedMs).toBeGreaterThanOrEqual(900);
  expect(runs()).toBe(3);
});

it("reports the last value when the wait expires", async () => {
  setup(["false"]);
  const { javascriptExec } = await import("../src/tools/javascript-exec.js");

  expect(JSON.parse((await javascriptExec({ ...input, untilTruthyMs: 1 })).content))
    .toMatchObject({ value: false, matched: false, timedOut: true });
});

it("keeps the single-run output shape without untilTruthyMs", async () => {
  const runs = setup(["0"]);
  const { javascriptExec } = await import("../src/tools/javascript-exec.js");

  expect(JSON.parse((await javascriptExec(input)).content))
    .toEqual({ value: 0, redacted: false, world: "MAIN" });
  expect(runs()).toBe(1);
});
