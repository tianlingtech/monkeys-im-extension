import { beforeEach, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

let chromeMock: ReturnType<typeof createChromeMock>;
let channel: InstanceType<typeof import("../src/cdp-channel.js").CdpChannel>;
let frames: Array<any>;
const root = { tabId: 1 };
const child = { tabId: 1, sessionId: "child" };

beforeEach(async () => {
  vi.resetModules();
  chromeMock = createChromeMock();
  vi.stubGlobal("chrome", chromeMock);
  const { CdpChannel } = await import("../src/cdp-channel.js");
  frames = [];
  channel = new CdpChannel((frame) => frames.push(frame));
});

function emit(source: object, method: string, params: object) {
  chromeMock.debugger.onEvent.emit(source, method, params);
}

function attach(sessionId = "child", source = root) {
  emit(source, "Target.attachedToTarget", {
    sessionId, waitingForDebugger: false,
    targetInfo: { targetId: `target-${sessionId}`, type: "worker", url: "" },
  });
}

function context(id: number, source = root) {
  emit(source, "Runtime.executionContextCreated", {
    context: { id, uniqueId: `unique-${id}`, origin: "", name: "" },
  });
}

async function command(method: string, target = root, params: object = {}) {
  await channel.handleCommand({
    id: "command", type: "cdp_command", command: "chrome.debugger.sendCommand",
    params: { target, method, params },
  });
}

function events(method: string) {
  return frames.filter((f) => f.params?.method === method);
}

it("supplies existing targets and contexts once when relay enables each domain", async () => {
  attach();
  context(1);
  context(2, child);
  channel.setRelayConnected(true);
  await command("Runtime.enable");
  await command("Target.setAutoAttach", root, {
    autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
  });
  await command("Runtime.enable", child);
  await command("Runtime.enable", child);
  expect(events("Runtime.executionContextCreated")).toHaveLength(2);
  expect(events("Target.attachedToTarget")).toHaveLength(1);
  expect(events("Target.attachedToTarget")[0].params.params.waitingForDebugger)
    .toBe(false);
  expect(chromeMock.debugger.sendCommand.mock.calls.map((c) => c[1]))
    .not.toContain("Runtime.runIfWaitingForDebugger");
});

it("does not replay destroyed contexts or detached descendants", async () => {
  attach();
  attach("nested", child);
  context(1);
  context(2);
  context(3, child);
  emit(root, "Runtime.executionContextDestroyed", { executionContextId: 1 });
  emit(root, "Target.detachedFromTarget", { sessionId: "child" });
  channel.setRelayConnected(true);
  await command("Runtime.enable");
  await command("Target.setAutoAttach", root, { autoAttach: true });
  await command("Runtime.enable", child);
  expect(events("Target.attachedToTarget")).toHaveLength(0);
  expect(events("Runtime.executionContextCreated").map((f) =>
    f.params.params.context.id)).toEqual([2]);
});

it("deduplicates live creation during enable and resets delivery on reconnect", async () => {
  context(1);
  channel.setRelayConnected(true);
  chromeMock.debugger.sendCommand.mockImplementation(async () => {
    context(2);
    return {};
  });
  await command("Runtime.enable");
  expect(events("Runtime.executionContextCreated")).toHaveLength(2);
  chromeMock.debugger.sendCommand.mockResolvedValue({});
  emit(root, "Runtime.executionContextsCleared", {});
  context(3);
  channel.setRelayConnected(false);
  channel.setRelayConnected(true);
  frames = [];
  await command("Runtime.enable");
  expect(events("Runtime.executionContextCreated").map((f) =>
    f.params.params.context.id)).toEqual([3]);
});

it("invalidates snapshots on explicit root detach and tab close", async () => {
  attach();
  context(1);
  const { debuggerManager } = await import("../src/debugger.js");
  await debuggerManager.detach(1);
  channel.setRelayConnected(true);
  await command("Runtime.enable");
  await command("Target.setAutoAttach", root, { autoAttach: true });
  expect(events("Runtime.executionContextCreated")).toHaveLength(0);
  expect(events("Target.attachedToTarget")).toHaveLength(0);
});

it("replays observed worker readiness once after its runtime context", async () => {
  attach();
  context(1, child);
  emit(child, "Inspector.workerScriptLoaded", {});
  channel.setRelayConnected(true);
  await command("Runtime.enable", child);
  await command("Runtime.enable", child);
  expect(events("Inspector.workerScriptLoaded")).toHaveLength(1);
  const stateEvents = frames.filter((f) => f.params?.source?.sessionId === "child")
    .map((f) => f.params.method);
  expect(stateEvents).toEqual([
    "Runtime.executionContextCreated", "Inspector.workerScriptLoaded",
  ]);
});

it("does not invent worker readiness after context clear or session replacement", async () => {
  attach();
  context(1, child);
  emit(child, "Inspector.workerScriptLoaded", {});
  emit(child, "Runtime.executionContextsCleared", {});
  context(2, child);
  channel.setRelayConnected(true);
  await command("Runtime.enable", child);
  expect(events("Inspector.workerScriptLoaded")).toHaveLength(0);
  emit(child, "Inspector.workerScriptLoaded", {});
  expect(events("Inspector.workerScriptLoaded")).toHaveLength(1);
  emit(root, "Target.detachedFromTarget", { sessionId: "child" });
  attach();
  context(3, child);
  frames = [];
  await command("Runtime.enable", child);
  expect(events("Inspector.workerScriptLoaded")).toHaveLength(0);
});

it("deduplicates live worker readiness during runtime initialization", async () => {
  attach();
  context(1, child);
  channel.setRelayConnected(true);
  chromeMock.debugger.sendCommand.mockImplementationOnce(async () => {
    emit(child, "Inspector.workerScriptLoaded", {});
    return {};
  });
  await command("Runtime.enable", child);
  expect(events("Inspector.workerScriptLoaded")).toHaveLength(1);
});
