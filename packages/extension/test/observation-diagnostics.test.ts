import { beforeEach, describe, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

let chromeMock: ReturnType<typeof createChromeMock>;
let collector: typeof import("../src/observation/collector.js").observationCollector;

beforeEach(async () => {
  vi.resetModules();
  vi.restoreAllMocks();
  chromeMock = createChromeMock();
  vi.stubGlobal("chrome", chromeMock);
  collector = (await import("../src/observation/collector.js"))
    .observationCollector;
});

describe("observation diagnostics", () => {
  it("logs bounded schema details without event content", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const state = await collector.observe(1, "console");
    chromeMock.debugger.onEvent.emit({ tabId: 1 }, "Runtime.consoleAPICalled", {
      type: "log", url: "https://private.example/sentinel",
      args: Array.from({ length: 12 }, () => ({
        type: 42, value: "private-value-sentinel",
      })),
    });

    expect(state.console.invalidEvents).toBe(1);
    expect(state.console.entries).toEqual([]);
    expect(warn).toHaveBeenCalledExactlyOnceWith("Invalid observation event.", {
      tabId: 1, kind: "console", method: "Runtime.consoleAPICalled",
      invalidEvents: 1, logLimit: 5,
      issues: Array.from({ length: 5 }, (_, index) => ({
        code: "invalid_type", path: ["args", index, "type"],
      })),
      omittedIssues: 7,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sentinel");
  });

  it("reports the category count and keeps valid collection running", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const state = await collector.observe(2, "network");
    chromeMock.debugger.onEvent.emit({ tabId: 2 }, "Network.loadingFinished", {});
    chromeMock.debugger.onEvent.emit({ tabId: 2 }, "Network.loadingFinished", {});
    chromeMock.debugger.onEvent.emit({ tabId: 2 }, "Network.requestWillBeSent", {
      requestId: "valid", request: { method: "GET", url: "https://fixture/" },
    });

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.at(-1)?.[1]).toMatchObject({
      tabId: 2, method: "Network.loadingFinished", invalidEvents: 2,
      issues: [{ code: "invalid_type", path: ["requestId"] }],
      omittedIssues: 0,
    });
    expect(state.network.entries).toHaveLength(1);
    expect(state.console.invalidEvents).toBe(0);
  });

  it("caps diagnostic events while preserving counts and clear behavior", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const state = await collector.observe(1, "network");
    for (let index = 0; index < 8; index += 1) {
      chromeMock.debugger.onEvent.emit({ tabId: 1 }, "Network.loadingFinished", {});
    }
    expect(warn).toHaveBeenCalledTimes(5);
    expect(state.network.invalidEvents).toBe(8);
    state.network.read(() => true, 100, true);
    chromeMock.debugger.onEvent.emit({ tabId: 1 }, "Network.loadingFinished", {});
    expect(warn).toHaveBeenCalledTimes(6);
    expect(state.network.invalidEvents).toBe(1);
  });
});
