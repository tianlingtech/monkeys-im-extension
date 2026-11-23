import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChromeMock, MockChromeEvent } from "./chrome-mock.js";

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup() {
  const chrome = createChromeMock();
  const ports: Array<{
    onMessage: MockChromeEvent<[unknown]>; onDisconnect: MockChromeEvent<[]>;
    postMessage: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  chrome.runtime.connectNative.mockImplementation(() => {
    const port = { onMessage: new MockChromeEvent<[unknown]>(),
      onDisconnect: new MockChromeEvent<[]>(), postMessage: vi.fn(), disconnect: vi.fn() };
    ports.push(port);
    return port;
  });
  vi.stubGlobal("chrome", chrome);
  const { NativeBridgeClient } = await import("../src/native-client.js");
  await new NativeBridgeClient().start();
  const settings = (request: unknown) => new Promise<any>((resolve) => {
    chrome.runtime.onMessage.emit(request, { id: chrome.runtime.id,
      url: chrome.runtime.getURL("options.html") }, resolve);
  });
  return { chrome, ports, settings };
}

it("registers stable local identity, defaults to default and renames on a new port", async () => {
  const { chrome, ports, settings } = await setup();
  const original = await settings({ type: "profile_get" });
  expect(original.profile.name).toBe("default");
  expect(ports[0]?.postMessage).toHaveBeenCalledWith({
    type: "profile_register", profile: original.profile,
  });
  const renamed = await settings({ type: "profile_set_name", name: "profile1" });
  expect(renamed.profile).toEqual({ ...original.profile, name: "profile1" });
  expect(ports[0]?.disconnect).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(250);
  expect(ports[1]?.postMessage).toHaveBeenCalledWith({
    type: "profile_register", profile: renamed.profile,
  });
  expect(await chrome.storage.local.get("mie.profile.v1"))
    .toEqual({ "mie.profile.v1": renamed.profile });
});

it("shows a conflict without overwriting stored name or reconnecting immediately", async () => {
  const { ports, settings, chrome } = await setup();
  ports[0]?.onMessage.emit({ type: "profile_status", status: "error", code: "PROFILE_CONFLICT" });
  expect((await settings({ type: "profile_get" })).status).toBe("PROFILE_CONFLICT");
  expect(chrome.runtime.connectNative).toHaveBeenCalledOnce();
  expect((await settings({ type: "profile_get" })).profile.name).toBe("default");
});

it("rejects invalid names and keeps working configuration on storage failure", async () => {
  const { chrome, settings, ports } = await setup();
  expect(await settings({ type: "profile_set_name", name: "../bad" }))
    .toHaveProperty("error");
  chrome.storage.local.set.mockRejectedValueOnce(new Error("Storage failed."));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await settings({ type: "profile_set_name", name: "profile1" }))
    .toHaveProperty("error");
  expect((await settings({ type: "profile_get" })).profile.name).toBe("default");
  expect(ports[0]?.disconnect).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalled();
  log.mockRestore();
});

it("never delivers a late tool response into the renamed profile connection", async () => {
  const { ports, settings } = await setup();
  ports[0]?.onMessage.emit({ type: "tool_request", id: "old", tool: "computer",
    args: { tabId: 1, action: "wait", milliseconds: 1000 } });
  await vi.advanceTimersByTimeAsync(0);
  await settings({ type: "profile_set_name", name: "profile1" });
  await vi.advanceTimersByTimeAsync(250);
  await vi.advanceTimersByTimeAsync(1000);
  expect(ports[1]?.postMessage.mock.calls.some(([frame]) => frame.id === "old")).toBe(false);
});

it("persists a user note, preserves it on rename, and rejects oversized notes", async () => {
  const { settings, chrome } = await setup();
  const result = await settings({ type: "profile_set_name", name: "default", note: "admin" });
  expect(result.profile.note).toBe("admin");
  expect((await settings({ type: "profile_set_name", name: "profile1" })).profile.note)
    .toBe("admin");
  expect(await settings({ type: "profile_set_name", name: "profile1",
    note: "x".repeat(201) })).toHaveProperty("error");
  expect((await chrome.storage.local.get("mie.profile.v1"))["mie.profile.v1"])
    .toMatchObject({ name: "profile1", note: "admin" });
});
