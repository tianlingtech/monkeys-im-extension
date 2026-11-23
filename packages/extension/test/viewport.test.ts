import { beforeEach, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

const VIEWPORT_METHODS = [
  "Emulation.setDeviceMetricsOverride", "Emulation.clearDeviceMetricsOverride",
  "Emulation.setEmulatedMedia", "Emulation.setTouchEmulationEnabled",
];

function setup() {
  const mock = createChromeMock();
  const calls: [string, unknown][] = [];
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 3, groupId: 4 }]);
  mock.debugger.sendCommand.mockImplementation(async (_target, method, params) => {
    if (VIEWPORT_METHODS.includes(String(method))) calls.push([method, params]);
    if (method === "Runtime.evaluate") {
      return { result: { value: { width: 1024, height: 768, deviceScaleFactor: 2 } } };
    }
    return {};
  });
  vi.stubGlobal("chrome", mock);
  return calls;
}

beforeEach(() => {
  vi.resetModules();
});

it.each([
  [true, { enabled: true, maxTouchPoints: 5 }],
  [false, { enabled: false }],
] as const)("mobile=%s toggles touch emulation with the metrics", async (mobile, touch) => {
  const calls = setup();
  const { setViewport } = await import("../src/tools/viewport.js");

  await setViewport({ tabId: 3, width: 1024, height: 768, deviceScaleFactor: 2, mobile });

  expect(calls).toEqual([
    ["Emulation.setDeviceMetricsOverride",
      { width: 1024, height: 768, deviceScaleFactor: 2, mobile }],
    ["Emulation.setTouchEmulationEnabled", touch],
  ]);
});

it("reset disables touch emulation", async () => {
  const calls = setup();
  const { setViewport } = await import("../src/tools/viewport.js");

  await setViewport({ tabId: 3, reset: true });

  expect(calls).toContainEqual(
    ["Emulation.setTouchEmulationEnabled", { enabled: false }]);
});

it("colorScheme alone leaves touch emulation untouched", async () => {
  const calls = setup();
  const { setViewport } = await import("../src/tools/viewport.js");

  await setViewport({ tabId: 3, colorScheme: "dark" });

  expect(calls.map(([method]) => method)).toEqual(["Emulation.setEmulatedMedia"]);
});

it("re-reads metrics until the override reaches the page", async () => {
  const mock = createChromeMock();
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 3, groupId: 4 }]);
  let reads = 0;
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method !== "Runtime.evaluate") return {};
    reads += 1;
    return { result: { value: reads === 1
      ? { width: 2091, height: 1184, deviceScaleFactor: 1 }
      : { width: 600, height: 900, deviceScaleFactor: 1 } } };
  });
  vi.stubGlobal("chrome", mock);
  const { setViewport } = await import("../src/tools/viewport.js");

  const result = await setViewport({ tabId: 3, width: 600, height: 900 });

  expect(JSON.parse(result.content)).toMatchObject({ width: 600, height: 900 });
  expect(reads).toBe(2);
});
