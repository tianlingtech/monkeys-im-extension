import { beforeEach, describe, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

describe("DebuggerManager", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("deduplicates concurrent attach and enables focus emulation", async () => {
    const chromeMock = createChromeMock();
    let resolveAttach: (() => void) | undefined;
    chromeMock.debugger.attach.mockImplementation(
      async () =>
        await new Promise<void>((resolve) => {
          resolveAttach = resolve;
        }),
    );
    vi.stubGlobal("chrome", chromeMock);
    const { DebuggerManager } = await import("../src/debugger.js");
    const manager = new DebuggerManager();

    const first = manager.ensureAttached(7);
    const second = manager.ensureAttached(7);
    await new Promise((resolve) => setImmediate(resolve));
    resolveAttach?.();
    await Promise.all([first, second]);

    expect(chromeMock.debugger.attach).toHaveBeenCalledOnce();
    expect(chromeMock.debugger.sendCommand).toHaveBeenCalledWith(
      { tabId: 7 },
      "Emulation.setFocusEmulationEnabled",
      { enabled: true },
    );
  });

  it("checks live debugger targets before every cold attach", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 4 },
    ]);
    vi.stubGlobal("chrome", chromeMock);
    const { DebuggerManager } = await import("../src/debugger.js");
    const manager = new DebuggerManager();

    await manager.ensureAttached(4);

    expect(chromeMock.debugger.getTargets).toHaveBeenCalledOnce();
    expect(chromeMock.debugger.attach).not.toHaveBeenCalled();
  });
});
