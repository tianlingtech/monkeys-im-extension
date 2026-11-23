import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let handlers: typeof import("../src/tools/index.js").TOOL_HANDLERS;

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
});

async function call(name: string, args: object) {
  const response = await handlers.get(name as never)!(args, {});
  return JSON.parse(response.content as string);
}

function log(text: string) {
  mock.debugger.onEvent.emit({ tabId: 1 }, "Runtime.consoleAPICalled", {
    type: "log", args: [{ type: "string", value: text }],
  });
}

it("archives valid snapshots independently from live clear and detach", async () => {
  handlers = (await import("../src/tools/index.js")).TOOL_HANDLERS;
  await call("observation_history", { action: "configure", enabled: true });
  await call("read_console_messages", { tabId: 1 });
  await call("read_network_requests", { tabId: 1 });
  log("console snapshot");
  mock.debugger.onEvent.emit({ tabId: 1 }, "Network.requestWillBeSent", {
    requestId: "r", request: { method: "GET", url: "https://fixture/a?token=x#secret",
      headers: { Authorization: "SECRET_HEADER" }, postData: "SECRET_POST" },
  });
  mock.debugger.onEvent.emit({ tabId: 1 }, "Network.responseReceived", {
    requestId: "r", response: { status: 200, mimeType: "text/plain",
      headers: { "Set-Cookie": "SECRET_COOKIE" }, body: "SECRET_BODY" },
  });
  mock.debugger.onEvent.emit({ tabId: 1 }, "Network.loadingFinished", { requestId: "r" });
  const saved = await call("observation_history", { action: "read" });
  expect(saved.records).toHaveLength(4);
  expect(new Set(saved.records.map((r: { captureId: string }) => r.captureId)).size).toBe(1);
  const stored = JSON.stringify(await mock.storage.local.get("mie.observationHistory.v1"));
  for (const secret of ["SECRET_HEADER", "SECRET_POST", "SECRET_COOKIE", "SECRET_BODY",
    "?token=", "#secret", "requestHeaders", "responseHeaders"]) {
    expect(stored).not.toContain(secret);
  }
  await call("read_console_messages", { tabId: 1, clear: true });
  await call("read_network_requests", { tabId: 1, clear: true });
  expect((await call("observation_history", { action: "read" })).records).toHaveLength(4);
  const { debuggerManager } = await import("../src/debugger.js");
  await debuggerManager.detach(1);
  await call("read_console_messages", { tabId: 1 });
  log("new capture");
  const current = await call("observation_history", { action: "read" });
  expect(current.records[0].captureId).not.toBe(saved.records[0].captureId);
  await expect(call("read_network_request", { tabId: 1, requestId: "r" })).rejects
    .toThrow("not found");
  await call("observation_history", { action: "clear" });
  expect((await call("read_console_messages", { tabId: 1 })).entries).toHaveLength(1);
  expect((await call("observation_history", { action: "read" })).records).toHaveLength(0);
});

it("keeps live observation available when history loading fails", async () => {
  mock.storage.local.get.mockRejectedValue(new Error("private load error"));
  handlers = (await import("../src/tools/index.js")).TOOL_HANDLERS;
  await call("read_console_messages", { tabId: 1 });
  log("live remains available");
  expect((await call("read_console_messages", { tabId: 1 })).entries[0].text)
    .toBe("live remains available");
  const state = await call("observation_history", { action: "status" });
  expect(state.error).toContain("load failed");
  expect(JSON.stringify(state)).not.toContain("private load error");
});

it("does not attach or require a live tab for historical queries", async () => {
  handlers = (await import("../src/tools/index.js")).TOOL_HANDLERS;
  mock.tabs.get.mockRejectedValue(new Error("Tab closed"));
  await call("observation_history", { action: "read", tabId: 5 });
  expect(mock.debugger.attach).not.toHaveBeenCalled();
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
});

it("does not archive console backlog replayed while a live domain initializes", async () => {
  handlers = (await import("../src/tools/index.js")).TOOL_HANDLERS;
  await call("observation_history", { action: "configure", enabled: true });
  mock.debugger.sendCommand.mockImplementation(async (_source, method) => {
    if (method === "Runtime.enable") log("browser cached before initialization");
    return {};
  });
  expect((await call("read_console_messages", { tabId: 1 })).entries).toHaveLength(1);
  expect((await call("observation_history", { action: "read" })).records).toHaveLength(0);
  log("after initialization");
  expect((await call("observation_history", { action: "read" })).records)
    .toHaveLength(1);
});

it("excludes child initialization backlog while still capturing live summaries", async () => {
  handlers = (await import("../src/tools/index.js")).TOOL_HANDLERS;
  await call("observation_history", { action: "configure", enabled: true });
  mock.debugger.onEvent.emit({ tabId: 1 }, "Target.attachedToTarget", {
    sessionId: "worker", waitingForDebugger: false,
    targetInfo: { type: "worker", targetId: "worker", url: "https://fixture/w.js" },
  });
  mock.debugger.sendCommand.mockImplementation(async (source, method) => {
    if (method === "Runtime.enable" && (source as { sessionId?: string }).sessionId) {
      mock.debugger.onEvent.emit(source, "Runtime.consoleAPICalled", {
        type: "log", args: [{ type: "string", value: "old child console" }],
      });
    }
    return {};
  });
  const live = await call("read_console_messages", { tabId: 1, includeSubSessions: true });
  expect(live.entries).toHaveLength(1);
  expect((await call("observation_history", { action: "read" })).records).toHaveLength(0);
  mock.debugger.onEvent.emit({ tabId: 1, sessionId: "worker" },
    "Runtime.consoleAPICalled", {
      type: "log", args: [{ type: "string", value: "new child console" }],
    });
  expect((await call("observation_history", { action: "read" })).records).toHaveLength(1);
});
