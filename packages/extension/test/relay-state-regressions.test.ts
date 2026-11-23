import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let channel: any;
let frames: any[];
const root = { tabId: 1 };
const child = { tabId: 1, sessionId: "child" };

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  const { CdpChannel } = await import("../src/cdp-channel.js");
  frames = [];
  channel = new CdpChannel((frame: any) => frames.push(frame));
});
function attach(waitingForDebugger = false) {
  mock.debugger.onEvent.emit(root, "Target.attachedToTarget", {
    sessionId: "child", waitingForDebugger,
    targetInfo: { targetId: "t", type: "worker", url: "" },
  });
}
async function command(method: string, target = root, params: object = {}) {
  await channel.handleCommand({
    id: "c", type: "cdp_command", command: "chrome.debugger.sendCommand",
    params: { target, method, params },
  });
}
function events(method: string) {
  return frames.filter((frame) => frame.params?.method === method);
}

it("updates actual resumed state even when relay disconnects during command", async () => {
  attach(true);
  channel.setRelayConnected(true);
  let resolve!: (value: {}) => void;
  mock.debugger.sendCommand.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const pending = command("Runtime.runIfWaitingForDebugger", child);
  channel.setRelayConnected(false);
  resolve({});
  await pending;
  channel.setRelayConnected(true);
  await command("Target.setAutoAttach", root, { autoAttach: true });
  expect(events("Target.attachedToTarget")[0].params.params.waitingForDebugger).toBe(false);
});

it("forwards detach of known child when disabling auto attach", async () => {
  attach();
  channel.setRelayConnected(true);
  await command("Target.setAutoAttach", root, { autoAttach: true });
  mock.debugger.sendCommand.mockImplementationOnce(async () => {
    mock.debugger.onEvent.emit(root, "Target.detachedFromTarget", { sessionId: "child" });
    return {};
  });
  await command("Target.setAutoAttach", root, { autoAttach: false });
  expect(events("Target.detachedFromTarget")).toHaveLength(1);
});

it("does not forward contexts after failed Runtime enable", async () => {
  channel.setRelayConnected(true);
  mock.debugger.sendCommand.mockRejectedValueOnce(new Error("Enable rejected"));
  await command("Runtime.enable");
  mock.debugger.onEvent.emit(root, "Runtime.executionContextCreated", {
    context: { id: 1, uniqueId: "u", origin: "", name: "" },
  });
  expect(events("Runtime.executionContextCreated")).toHaveLength(0);
});

function context(id: number, source = root) {
  mock.debugger.onEvent.emit(source, "Runtime.executionContextCreated", {
    context: { id, uniqueId: `u-${id}`, origin: "", name: "" },
  });
}

it("keeps new successful enable after an older enable failure", async () => {
  channel.setRelayConnected(true);
  let reject!: (reason: Error) => void;
  mock.debugger.sendCommand.mockImplementationOnce(() => new Promise((_done, fail) => { reject = fail; }));
  const old = command("Runtime.enable");
  await command("Runtime.enable");
  reject(new Error("Old enable failed"));
  await old;
  context(2);
  expect(events("Runtime.executionContextCreated")).toHaveLength(1);
});

it("does not let an old disable response clear contexts of a newer enable", async () => {
  context(1);
  channel.setRelayConnected(true);
  await command("Runtime.enable");
  let resolve!: (value: {}) => void;
  mock.debugger.sendCommand.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const old = command("Runtime.disable");
  mock.debugger.onEvent.emit(root, "Runtime.executionContextsCleared", {});
  await command("Runtime.enable");
  context(2);
  resolve({});
  await old;
  channel.setRelayConnected(false);
  channel.setRelayConnected(true);
  frames = [];
  await command("Runtime.enable");
  expect(events("Runtime.executionContextCreated").map((f) => f.params.params.context.id)).toEqual([2]);
});

it("does not resume a replacement session after an old resume response", async () => {
  attach(true);
  channel.setRelayConnected(true);
  let resolve!: (value: {}) => void;
  mock.debugger.sendCommand.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const old = command("Runtime.runIfWaitingForDebugger", child);
  mock.debugger.onEvent.emit(root, "Target.detachedFromTarget", { sessionId: "child" });
  attach(true);
  resolve({});
  await old;
  await command("Target.setAutoAttach", root, { autoAttach: true });
  expect(events("Target.attachedToTarget")[0].params.params.waitingForDebugger).toBe(true);
});

it("fails snapshot initialization explicitly after context count overflow", async () => {
  for (let id = 0; id < 257; id++) context(id);
  channel.setRelayConnected(true);
  await command("Runtime.enable");
  expect(frames.at(-1).error.message).toContain("snapshot is incomplete");
});

it("enforces snapshot size after target metadata changes", async () => {
  attach();
  mock.debugger.onEvent.emit(root, "Target.targetInfoChanged", {
    targetInfo: { targetId: "t", type: "worker", url: "x".repeat(16_320) },
  });
  channel.setRelayConnected(true);
  await command("Target.setAutoAttach", root, { autoAttach: true });
  const event = events("Target.attachedToTarget")[0];
  expect(event === undefined || JSON.stringify(event.params.params).length <= 16_384).toBe(true);
});

it("keeps contexts from a new relay generation when an old disable completes", async () => {
  context(1);
  channel.setRelayConnected(true);
  await command("Runtime.enable");
  let resolve!: (value: {}) => void;
  mock.debugger.sendCommand.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const old = command("Runtime.disable");
  mock.debugger.onEvent.emit(root, "Runtime.executionContextsCleared", {});
  channel.setRelayConnected(false);
  channel.setRelayConnected(true);
  await command("Runtime.enable");
  context(9);
  resolve({});
  await old;
  channel.setRelayConnected(false);
  channel.setRelayConnected(true);
  frames = [];
  await command("Runtime.enable");
  expect(events("Runtime.executionContextCreated").map((f) => f.params.params.context.id)).toEqual([9]);
});

it("keeps live contexts emitted by a newer pending enable before old disable completes", async () => {
  context(1);
  channel.setRelayConnected(true);
  await command("Runtime.enable");
  let finishDisable!: (value: {}) => void;
  let finishEnable!: (value: {}) => void;
  mock.debugger.sendCommand.mockImplementationOnce(() => new Promise((done) => { finishDisable = done; }));
  const old = command("Runtime.disable");
  mock.debugger.onEvent.emit(root, "Runtime.executionContextsCleared", {});
  mock.debugger.sendCommand.mockImplementationOnce(() => new Promise((done) => { finishEnable = done; }));
  const next = command("Runtime.enable");
  context(10);
  finishDisable({});
  await old;
  finishEnable({});
  await next;
  channel.setRelayConnected(false);
  channel.setRelayConnected(true);
  frames = [];
  await command("Runtime.enable");
  expect(events("Runtime.executionContextCreated").map((f) => f.params.params.context.id)).toEqual([10]);
});
