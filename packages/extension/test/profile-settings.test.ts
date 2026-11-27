import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChromeMock, MockChromeEvent } from "./chrome-mock.js";

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup(stored: Record<string, unknown> = {}) {
  const chrome = createChromeMock();
  await chrome.storage.local.set(stored);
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

const conflict = {
  type: "profile_status", status: "error", code: "PROFILE_CONFLICT",
};
const get = { type: "profile_get" };
const key = "mie.profile.v1";

it("saves an accepted alternative for a legacy default and reuses it on restart", async () => {
  const legacy = { id: crypto.randomUUID(), name: "default", note: "example" };
  const { ports, settings, chrome } = await setup({ [key]: legacy });
  ports[0]!.onMessage.emit({ type: "profile_name_taken" });
  ports[0]!.onMessage.emit(conflict);
  expect((await settings(get)).status).toBe("PROFILE_CONFLICT");
  await vi.advanceTimersByTimeAsync(250);
  const profile = { ...legacy, name: expect.stringMatching(/^profile-[a-f0-9]{8}$/) };
  expect(ports[1]!.postMessage).toHaveBeenCalledWith({ type: "profile_register", profile });
  expect(await chrome.storage.local.get(key)).toEqual({ [key]: legacy });
  ports[1]!.onMessage.emit({ type: "profile_status", status: "online" });
  expect(await settings(get)).toEqual({ profile, status: "online" });
  const stored = await chrome.storage.local.get(key);
  expect(stored[key]).toEqual(profile);
  const restarted = await setup(stored);
  expect((await restarted.settings(get)).profile).toEqual(stored[key]);
});

it("keeps the existing name and UUID when the alternative is rejected too", async () => {
  const { ports, settings, chrome } = await setup();
  const original = (await settings(get)).profile;
  ports[0]!.onMessage.emit(conflict);
  await vi.advanceTimersByTimeAsync(250);
  ports[1]!.onMessage.emit(conflict);
  expect(await settings(get)).toEqual({ profile: original, status: "PROFILE_CONFLICT" });
  expect(await chrome.storage.local.get(key)).toEqual({ [key]: original });
  await vi.advanceTimersByTimeAsync(500);
  expect(ports[2]!.postMessage).toHaveBeenCalledWith({
    type: "profile_register", profile: original,
  });
});

it("reclaims an existing default when its previous bridge exits during retry", async () => {
  const profile = { id: crypto.randomUUID(), name: "default" };
  const { ports, settings } = await setup({ [key]: profile });
  ports[0]!.onMessage.emit(conflict);
  await vi.advanceTimersByTimeAsync(250);
  expect(ports[1]!.postMessage).toHaveBeenCalledWith({ type: "profile_register", profile });
  ports[1]!.onMessage.emit({ type: "profile_status", status: "online" });
  expect(await settings(get)).toEqual({ profile, status: "online" });
});

it.each(["default", "work"])("honors an explicitly saved %s after restart", async name => {
  const first = await setup();
  const { profile } = await first.settings({ type: "profile_set_name", name });
  const stored = await first.chrome.storage.local.get([key, "mie.profile.manualDefault"]);
  const { settings, ports } = await setup(stored);
  ports[0]!.onMessage.emit({ type: "profile_name_taken" });
  ports[0]!.onMessage.emit(conflict);
  expect((await settings(get)).status).toBe("PROFILE_CONFLICT");
  await vi.advanceTimersByTimeAsync(250);
  expect(ports[1]!.postMessage).toHaveBeenCalledWith({ type: "profile_register", profile });
});

it("ignores an old registration result while a manual rename is being saved", async () => {
  const { ports, settings } = await setup();
  ports[0]!.onMessage.emit(conflict);
  await vi.advanceTimersByTimeAsync(250);
  const rename = settings({ type: "profile_set_name", name: "work" });
  ports[1]!.onMessage.emit({ type: "profile_status", status: "online" });
  expect(await settings(get)).toMatchObject({ profile: { name: "work" }, status: "connecting" });
  expect((await rename).status).toBe("connecting");
});

it("retries the accepted name if persisting it temporarily fails", async () => {
  const { chrome, ports, settings } = await setup();
  ports[0]!.onMessage.emit(conflict);
  await vi.advanceTimersByTimeAsync(250);
  const proposed = ports[1]!.postMessage.mock.calls[0]![0].profile;
  chrome.storage.local.set.mockRejectedValueOnce(new Error("Storage unavailable."));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const online = { type: "profile_status", status: "online" };
    ports[1]!.onMessage.emit(online);
    await vi.advanceTimersByTimeAsync(500);
    expect(log).toHaveBeenCalledWith(
      "Unable to persist registered profile name.", expect.any(Error),
    );
    expect((await settings(get)).profile.name).toBe("default");
    expect(ports[2]!.postMessage).toHaveBeenCalledWith({
      type: "profile_register", profile: proposed,
    });
    ports[2]!.onMessage.emit(online);
    expect(await settings(get)).toEqual({ profile: proposed, status: "online" });
  } finally {
    log.mockRestore();
  }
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
