import { beforeEach, expect, it, vi } from "vitest";
import { ReadNetworkRequestsInputSchema as NetworkSchema,
  ReadNetworkRequestInputSchema as DetailSchema } from "@mie/tool-defs/schemas";
import { createChromeMock } from "./chrome-mock.js";
let mock: ReturnType<typeof createChromeMock>;
let handlers: any;
let detail: any;
let channel: any;
beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  handlers = await import("../src/tools/observability.js");
  detail = await import("../src/tools/network-request.js");
  const { CdpChannel } = await import("../src/cdp-channel.js");
  channel = new CdpChannel(() => undefined);
});
function attach(tabId: number, sessionId: string, type = "worker", targetId = sessionId) {
  mock.debugger.onEvent.emit({ tabId }, "Target.attachedToTarget", {
    sessionId, waitingForDebugger: false, targetInfo: { targetId, type, url: "" },
  });
}
function request(source: object) {
  mock.debugger.onEvent.emit(source, "Network.requestWillBeSent", {
    requestId: "same", request: { url: "/fixture", method: "GET" },
  });
  mock.debugger.onEvent.emit(source, "Network.responseReceived", {
    requestId: "same", response: { status: 200, mimeType: "text/plain" },
  });
  mock.debugger.onEvent.emit(source, "Network.loadingFinished", { requestId: "same" });
}
async function read(tabId = 1) {
  return JSON.parse((await handlers.readNetworkRequests(NetworkSchema.parse({
    tabId, includeSubSessions: true,
  }))).content);
}
async function get(sessionId: string) {
  return detail.readNetworkRequest(DetailSchema.parse({
    tabId: 1, requestId: "same", sessionId, includeBody: false,
  }));
}

it("invalidates service association on root navigation before native detach", async () => {
  attach(1, "service-a", "service_worker", "shared");
  await read();
  request({ targetId: "shared" });
  mock.tabs.onUpdated.emit(1, { status: "loading" }, { id: 1 });
  await expect(get("service-a")).rejects.toThrow();
});

it("does not preserve service association after a failed relay detach", async () => {
  attach(1, "service-a", "service_worker", "shared");
  await read();
  request({ targetId: "shared" });
  channel.setRelayConnected(true);
  mock.debugger.sendCommand.mockImplementation(async (_source, method) => {
    if (method === "Target.detachFromTarget") throw new Error("Detach rejected");
    return {};
  });
  await channel.handleCommand({ id: "detach", type: "cdp_command",
    command: "chrome.debugger.sendCommand", params: {
      target: { tabId: 1 }, method: "Target.detachFromTarget", params: { sessionId: "service-a" },
    } });
  mock.debugger.onEvent.emit({ tabId: 1 }, "Target.detachedFromTarget", { sessionId: "service-a" });
  await expect(get("service-a")).rejects.toThrow();
});

it("keeps a new owner added while the old last owner detach is pending", async () => {
  attach(1, "service-a", "service_worker", "shared");
  await read();
  let finish!: () => void;
  mock.debugger.detach.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
  mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  attach(2, "service-b", "service_worker", "shared");
  const reading = read(2);
  const { serviceTargets } = await import("../src/observation/service-targets.js");
  await vi.waitFor(() => expect((serviceTargets as any).targets.get("shared").owners.size).toBe(1));
  finish();
  const result = await reading;
  expect(result.subSessions).toEqual({ active: 1, errors: [], truncated: false });
});

it("rejects an inflight child body after its source is detached", async () => {
  attach(1, "worker-a");
  await read();
  request({ tabId: 1, sessionId: "worker-a" });
  let finish!: (value: object) => void;
  mock.debugger.sendCommand.mockImplementation(async (_source, method) => {
    if (method === "Network.getResponseBody") return new Promise((done) => { finish = done; });
    return {};
  });
  const reading = detail.readNetworkRequest(DetailSchema.parse({
    tabId: 1, requestId: "same", sessionId: "worker-a",
  }));
  const rejected = expect(reading).rejects.toThrow("expired");
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  mock.debugger.onEvent.emit({ tabId: 1 }, "Target.detachedFromTarget", { sessionId: "worker-a" });
  finish({ body: "fixture", base64Encoded: false });
  await rejected;
});

it("never detaches a private target whose attach was rejected", async () => {
  attach(1, "service-a", "service_worker", "shared");
  const originalAttach = mock.debugger.attach.getMockImplementation()!;
  mock.debugger.attach.mockImplementation(async (target) => {
    if (target.targetId) throw new Error("Not owned");
    return originalAttach(target);
  });
  expect((await read()).subSessions.active).toBe(0);
  mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
  await new Promise((done) => setTimeout(done, 20));
  expect(mock.debugger.detach.mock.calls.filter((call) => call[0].targetId)).toHaveLength(0);
});

it("does not report a child ready while its first domain enable is pending", async () => {
  attach(1, "worker-a");
  let finish!: () => void;
  mock.debugger.sendCommand.mockImplementation(async (source, method) => {
    if ((source as any).sessionId === "worker-a" && method === "Network.enable") {
      return new Promise((done) => { finish = () => done({}); });
    }
    return {};
  });
  const first = read();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  let secondResult: any;
  const second = read().then((result) => { secondResult = result; });
  await new Promise((done) => setTimeout(done, 20));
  const prematureActive = secondResult?.subSessions.active;
  finish();
  await Promise.all([first, second]);
  expect(prematureActive ?? 0).toBe(0);
});
