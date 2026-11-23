import { beforeEach, expect, it, vi } from "vitest";
import { ReadConsoleMessagesInputSchema as ConsoleSchema,
  ReadNetworkRequestsInputSchema as NetworkSchema,
  ReadNetworkRequestInputSchema as DetailSchema } from "@mie/tool-defs/schemas";

import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let handlers: typeof import("../src/tools/observability.js");
let detail: typeof import("../src/tools/network-request.js");
let channel: InstanceType<typeof import("../src/cdp-channel.js").CdpChannel>;
let frames: unknown[];

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  handlers = await import("../src/tools/observability.js");
  detail = await import("../src/tools/network-request.js");
  const { CdpChannel } = await import("../src/cdp-channel.js");
  frames = [];
  channel = new CdpChannel((frame) => frames.push(frame));
});

function attach(tabId: number, sessionId: string, type = "worker", targetId = sessionId) {
  mock.debugger.onEvent.emit({ tabId }, "Target.attachedToTarget", {
    sessionId, waitingForDebugger: false, targetInfo: { targetId, type, url: "" },
  });
}

function request(source: object, requestId = "same", url = "/child") {
  mock.debugger.onEvent.emit(source, "Network.requestWillBeSent", {
    requestId, request: { url, method: "GET" },
  });
  mock.debugger.onEvent.emit(source, "Network.responseReceived", {
    requestId, response: { status: 200, mimeType: "text/plain" },
  });
  mock.debugger.onEvent.emit(source, "Network.loadingFinished", { requestId });
}

async function read(tabId = 1, extra: Record<string, unknown> = {}) {
  const result = await handlers.readNetworkRequests(NetworkSchema.parse({ tabId, ...extra }));
  return JSON.parse(result.content);
}

async function get(sessionId?: string, extra: Record<string, unknown> = {}) {
  const result = await detail.readNetworkRequest(DetailSchema.parse({
    tabId: 1, requestId: "same", ...(sessionId ? { sessionId } : {}), ...extra,
  }));
  return JSON.parse(result.content);
}

it("captures child only after opt-in and separates same request IDs", async () => {
  attach(1, "worker-a");
  attach(1, "worker-b");
  await read();
  request({ tabId: 1, sessionId: "worker-a" });
  expect((await read()).entries).toHaveLength(0);
  const first = await read(1, { includeSubSessions: true });
  expect(first.subSessions).toEqual({ active: 2, errors: [], truncated: false });
  request({ tabId: 1 }, "same", "/root");
  request({ tabId: 1, sessionId: "worker-a" }, "same", "/a");
  request({ tabId: 1, sessionId: "worker-b" }, "same", "/b");
  mock.debugger.sendCommand.mockImplementation(async (source, method) =>
    method === "Network.getResponseBody"
      ? { body: (source as { sessionId?: string }).sessionId ?? "root", base64Encoded: false }
      : {});
  expect((await read()).entries.map((x: { url: string }) => x.url)).toEqual(["/root"]);
  expect((await get()).body.text).toBe("root");
  expect((await get("worker-a")).body.text).toBe("worker-a");
  expect((await get("worker-b")).request.url).toBe("/b");
  await expect(get("unknown")).rejects.toThrow("not found");
  await read(1, { clear: true });
  expect((await read(1, { includeSubSessions: true })).entries).toHaveLength(0);
});

it("keeps summaries but rejects details after child detach", async () => {
  attach(1, "worker-a");
  await read(1, { includeSubSessions: true });
  request({ tabId: 1, sessionId: "worker-a" });
  mock.debugger.onEvent.emit({ tabId: 1 }, "Target.detachedFromTarget", {
    sessionId: "worker-a",
  });
  expect((await read(1, { includeSubSessions: true })).entries).toHaveLength(1);
  await expect(get("worker-a", { includeBody: false })).rejects.toThrow("expired");
});

it("reports child enable failure and permits explicit retry", async () => {
  attach(1, "worker-a");
  mock.debugger.sendCommand.mockImplementation(async (source, method) => {
    if ((source as { sessionId?: string }).sessionId && method === "Network.enable") {
      throw new Error("private diagnostic details");
    }
    return {};
  });
  const failed = await read(1, { includeSubSessions: true });
  expect(failed.subSessions.active).toBe(0);
  expect(failed.subSessions.errors).toHaveLength(1);
  expect(JSON.stringify(failed)).not.toContain("private diagnostic");
  mock.debugger.sendCommand.mockResolvedValue({});
  expect((await read(1, { includeSubSessions: true })).subSessions)
    .toEqual({ active: 1, errors: [], truncated: false });
});

it("preserves Playwright auto-attach wait configuration", async () => {
  channel.setRelayConnected(true);
  await channel.handleCommand({ id: "pw", type: "cdp_command",
    command: "chrome.debugger.sendCommand", params: {
      target: { tabId: 1 }, method: "Target.setAutoAttach",
      params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    } });
  await read(1, { includeSubSessions: true });
  const calls = mock.debugger.sendCommand.mock.calls.filter((c) => c[1] === "Target.setAutoAttach");
  expect(calls).toHaveLength(1);
  expect(calls[0][2]).toMatchObject({ waitForDebuggerOnStart: true });
});

it("uses a shared private service target and releases only its last owner", async () => {
  attach(1, "service-a", "service_worker", "shared-service");
  attach(2, "service-b", "service_worker", "shared-service");
  await Promise.all([read(1, { includeSubSessions: true }),
    read(2, { includeSubSessions: true })]);
  const directAttaches = mock.debugger.attach.mock.calls
    .filter((c) => c[0].targetId === "shared-service");
  expect(directAttaches).toHaveLength(1);
  request({ targetId: "shared-service" });
  expect((await read(1, { includeSubSessions: true })).entries[0].source.sessionId)
    .toBe("service-a");
  expect((await read(2, { includeSubSessions: true })).entries[0].source.sessionId)
    .toBe("service-b");
  mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
  await Promise.resolve();
  expect(mock.debugger.detach.mock.calls.filter((c) => c[0].targetId)).toHaveLength(0);
  mock.tabs.onRemoved.emit(2, { windowId: 1, isWindowClosing: false });
  await vi.waitFor(() => expect(mock.debugger.detach)
    .toHaveBeenCalledWith({ targetId: "shared-service" }));
});

it("starts console child capture without enabling child Network", async () => {
  attach(1, "worker-a");
  await handlers.readConsoleMessages(ConsoleSchema.parse({
    tabId: 1, includeSubSessions: true,
  }));
  mock.debugger.onEvent.emit({ tabId: 1, sessionId: "worker-a" },
    "Runtime.consoleAPICalled", { type: "log", args: [{ type: "string", value: "child" }] });
  const result = await handlers.readConsoleMessages(ConsoleSchema.parse({
    tabId: 1, includeSubSessions: true,
  }));
  expect(JSON.parse(result.content).entries[0]).toMatchObject({
    text: "child", source: { sessionId: "worker-a", targetType: "worker" },
  });
  expect(mock.debugger.sendCommand.mock.calls.map((c) => c[1])).not.toContain("Network.enable");
});

it("normalizes native child detach without invalidating the relay root", async () => {
  attach(1, "worker-a");
  channel.setRelayConnected(true);
  await channel.handleCommand({ id: "pw", type: "cdp_command",
    command: "chrome.debugger.sendCommand", params: {
      target: { tabId: 1 }, method: "Target.setAutoAttach",
      params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    } });
  await read(1, { includeSubSessions: true });
  request({ tabId: 1 }, "root-only", "/root");
  request({ tabId: 1, sessionId: "worker-a" });
  frames = [];
  mock.debugger.onDetach.emit({ tabId: 1, sessionId: "worker-a" } as never,
    "target_closed");
  expect(JSON.stringify(frames)).toContain("Target.detachedFromTarget");
  expect(JSON.stringify(frames)).not.toContain('"event":"chrome.debugger.onDetach"');
  expect((await read()).entries).toHaveLength(1);
  await expect(get("worker-a", { includeBody: false })).rejects.toThrow("expired");
});
