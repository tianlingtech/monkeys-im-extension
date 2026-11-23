import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";
let mock: ReturnType<typeof createChromeMock>;
let channel: any;
let frames: any[];
const root = { tabId: 1 };
beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  const { CdpChannel } = await import("../src/cdp-channel.js");
  frames = [];
  channel = new CdpChannel((frame: any) => frames.push(frame));
});
function attach(sessionId = "worker") {
  mock.debugger.onEvent.emit(root, "Target.attachedToTarget", {
    sessionId, waitingForDebugger: false,
    targetInfo: { targetId: sessionId, type: "worker", url: "" },
  });
}
function command(method: string, params: object = {}) {
  return channel.handleCommand({ id: method, type: "cdp_command",
    command: "chrome.debugger.sendCommand", params: { target: root, method, params } });
}
function attachments() {
  return frames.filter((frame) => frame.params?.method === "Target.attachedToTarget");
}

it("delivers a cached worker after its successful auto attach reply", async () => {
  attach();
  channel.setRelayConnected(true);
  await command("Target.setAutoAttach", { autoAttach: true });
  expect(frames.map((frame) => frame.type)).toEqual(["cdp_result", "cdp_event"]);
  expect(attachments()).toHaveLength(1);
});

it("does not block cached worker discovery on an unrelated pending evaluation", async () => {
  attach();
  channel.setRelayConnected(true);
  let finish!: (result: object) => void;
  mock.debugger.sendCommand.mockImplementation(async (_source, method) => {
    if (method === "Runtime.evaluate") return new Promise((done) => { finish = done; });
    return {};
  });
  const pending = command("Runtime.evaluate", { expression: "new Promise(() => {})", awaitPromise: true });
  await command("Target.setAutoAttach", { autoAttach: true });
  const delivered = attachments().length;
  finish({});
  await pending;
  expect(delivered).toBe(1);
});

it("drops a deferred worker detached before its response boundary", async () => {
  attach();
  channel.setRelayConnected(true);
  let finish!: (result: object) => void;
  mock.debugger.sendCommand.mockImplementation(async (_source, method) => {
    if (method === "Runtime.enable") return new Promise((done) => { finish = done; });
    return {};
  });
  const pending = command("Runtime.enable");
  await command("Target.setAutoAttach", { autoAttach: true });
  mock.debugger.onEvent.emit(root, "Target.detachedFromTarget", { sessionId: "worker" });
  finish({});
  await pending;
  expect(attachments()).toHaveLength(0);
});

it("returns one error reply without rejecting when a deferred snapshot becomes oversized", async () => {
  attach();
  channel.setRelayConnected(true);
  let finish!: (result: object) => void;
  mock.debugger.sendCommand.mockImplementation(async (_source, method) => {
    if (method === "Page.enable") return new Promise((done) => { finish = done; });
    return {};
  });
  const pending = command("Page.enable");
  await command("Target.setAutoAttach", { autoAttach: true });
  mock.debugger.onEvent.emit(root, "Target.targetInfoChanged", {
    targetInfo: { targetId: "worker", type: "worker", url: "x".repeat(20_000) },
  });
  finish({});
  await expect(pending).resolves.toBeUndefined();
  const replies = frames.filter((frame) => frame.type === "cdp_result" && frame.id === "Page.enable");
  expect(replies).toHaveLength(1);
  expect(replies[0].error.message).toContain("snapshot is incomplete");
  expect(replies[0]).not.toHaveProperty("payload");
  expect(attachments()).toHaveLength(0);
});
