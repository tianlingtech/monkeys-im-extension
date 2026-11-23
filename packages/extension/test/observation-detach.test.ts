import { beforeEach, describe, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

let chromeMock: ReturnType<typeof createChromeMock>;
let collector: typeof import("../src/observation/collector.js").observationCollector;

beforeEach(async () => {
  vi.resetModules();
  chromeMock = createChromeMock();
  vi.stubGlobal("chrome", chromeMock);
  collector = (await import("../src/observation/collector.js"))
    .observationCollector;
});

function emit(tabId: number, text: string) {
  chromeMock.debugger.onEvent.emit({ tabId }, "Runtime.consoleAPICalled", {
    type: "log", args: [{ type: "string", value: text }],
  });
  chromeMock.debugger.onEvent.emit({ tabId }, "Network.requestWillBeSent", {
    requestId: text, request: { method: "GET", url: `https://fixture/${text}` },
  });
}

describe("observation after silent API detach", () => {
  it("replaces both caches and enables both domains after reattach", async () => {
    const old = await collector.observe(1, "console");
    await collector.observe(1, "network");
    const other = await collector.observe(2, "console");
    emit(1, "old");
    emit(2, "other");
    await chromeMock.debugger.detach({ tabId: 1 });

    const current = await collector.observe(1, "console");
    await collector.observe(1, "network");

    expect(current).not.toBe(old);
    expect(current.console.entries).toEqual([]);
    expect(current.network.entries).toEqual([]);
    expect(await collector.observe(2, "console")).toBe(other);
    const calls = chromeMock.debugger.sendCommand.mock.calls;
    for (const method of ["Runtime.enable", "Network.enable"]) {
      expect(calls.filter(([target, name]) =>
        target.tabId === 1 && name === method,
      )).toHaveLength(2);
    }
    emit(1, "new");
    expect(current.console.entries).toHaveLength(1);
    expect(current.network.entries).toHaveLength(1);
  });

  it.each(["console", "network"] as const)(
    "rejects %s initialization completed after silent detach",
    async (kind) => {
      const method = kind === "console" ? "Runtime.enable" : "Network.enable";
      let finish!: (value: object) => void;
      let started!: () => void;
      const enabling = new Promise<void>((resolve) => { started = resolve; });
      chromeMock.debugger.sendCommand.mockImplementation(async (_target, name) => {
        if (name !== method) return {};
        started();
        return await new Promise<object>((resolve) => { finish = resolve; });
      });
      const pending = collector.observe(1, kind);
      const rejected = expect(pending).rejects.toThrow("Observation ended");
      await enabling;
      emit(1, "old");
      await chromeMock.debugger.detach({ tabId: 1 });
      finish({});
      await rejected;

      chromeMock.debugger.sendCommand.mockResolvedValue({});
      const state = await collector.observe(1, kind);
      expect(state[kind].entries).toEqual([]);
    },
  );

  it("invalidates through the production CDP detach handler", async () => {
    const { CdpChannel } = await import("../src/cdp-channel.js");
    const sendFrame = vi.fn();
    const channel = new CdpChannel(sendFrame);
    const old = await collector.observe(1, "console");
    emit(1, "old");
    await channel.handleCommand({
      id: "detach", type: "cdp_command", command: "chrome.debugger.detach",
      params: { target: { tabId: 1 } },
    });
    expect(sendFrame).toHaveBeenCalledWith({
      type: "cdp_event", event: "chrome.debugger.onDetach",
      params: { source: { tabId: 1 }, reason: "detached_by_command" },
    });
    expect(await collector.observe(1, "console")).not.toBe(old);
  });

  it("preserves live observation when the native detach fails", async () => {
    const { debuggerManager } = await import("../src/debugger.js");
    const old = await collector.observe(1, "console");
    emit(1, "keep");
    chromeMock.debugger.detach.mockRejectedValue(new Error("detach rejected"));

    await expect(debuggerManager.detach(1)).rejects.toThrow("detach rejected");

    expect(await collector.observe(1, "console")).toBe(old);
    expect(old.console.entries).toHaveLength(1);
  });

  it("does not let stale completion erase a new observation", async () => {
    let finish!: (value: object) => void;
    let started!: () => void;
    const enabling = new Promise<void>((resolve) => { started = resolve; });
    chromeMock.debugger.sendCommand.mockImplementation(async (_target, name) => {
      if (name !== "Runtime.enable") return {};
      started();
      return await new Promise<object>((resolve) => { finish = resolve; });
    });
    const old = collector.observe(1, "console");
    const rejected = expect(old).rejects.toThrow("Observation ended");
    await enabling;
    await chromeMock.debugger.detach({ tabId: 1 });
    chromeMock.debugger.sendCommand.mockResolvedValue({});
    const current = await collector.observe(1, "console");
    emit(1, "new");
    finish({});
    await rejected;

    expect(await collector.observe(1, "console")).toBe(current);
    expect(current.console.entries).toHaveLength(1);
  });

  it.each(["resolve", "reject"] as const)(
    "keeps a replacement session when stale focus setup settles with %s",
    async (outcome) => {
      const { debuggerManager } = await import("../src/debugger.js");
      let finish!: () => void;
      let started!: () => void;
      const settingUp = new Promise<void>((resolve) => { started = resolve; });
      chromeMock.debugger.sendCommand.mockImplementationOnce(async () => {
        started();
        return await new Promise<object>((resolve, reject) => {
          finish = () => outcome === "resolve"
            ? resolve({}) : reject(new Error("old focus setup rejected"));
        });
      });
      const old = collector.observe(1, "console");
      const rejected = expect(old).rejects.toThrow();
      await settingUp;
      await debuggerManager.detach(1);
      const current = await collector.observe(1, "console");
      emit(1, "new");
      finish();
      await rejected;

      expect(await debuggerManager.isAttached(1)).toBe(true);
      expect(await collector.observe(1, "console")).toBe(current);
      expect(current.console.entries).toHaveLength(1);
      expect(chromeMock.debugger.detach).toHaveBeenCalledOnce();
    },
  );
});
