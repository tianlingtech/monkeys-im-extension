import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let channel: import("../src/cdp-channel.js").CdpChannel;
let frames: unknown[];

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Target.getTargetInfo") {
      return { targetInfo: { browserContextId: "profile-context" } };
    }
    return method === "Network.getAllCookies" ? { cookies: [] } : {};
  });
  vi.stubGlobal("chrome", mock);
  frames = [];
  const { CdpChannel } = await import("../src/cdp-channel.js");
  channel = new CdpChannel(frame => frames.push(frame));
});

async function call(method: string, params: Record<string, unknown> = {},
  sessionId?: string) {
  await channel.handleCommand({ type: "cdp_command", id: "probe",
    command: "chrome.debugger.sendCommand", params: {
      target: { tabId: 7, browser: true, ...(sessionId ? { sessionId } : {}) },
      method, params,
    } });
  return frames.at(-1);
}

it.each([
  ["Storage.getCookies", "Network.getAllCookies", {}],
  ["Storage.setCookies", "Network.setCookies", { cookies: [{ name: "fixture",
    value: "SYNTHETIC_COOKIE", domain: "fixture.test", path: "/" }] }],
  ["Storage.clearCookies", "Network.clearBrowserCookies", {}],
])("routes %s through its tab's cookie API", async (method, mapped, params) => {
  const result = await call(method, params);
  expect(result).toHaveProperty("payload");
  expect(mock.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 7 }, mapped, params);
  expect(mock.debugger.sendCommand.mock.calls.some(([, name]) =>
    name.startsWith("Storage."))).toBe(false);
});

it.each(["Storage.getCookies", "Storage.setCookies", "Storage.clearCookies"])(
  "rejects foreign contexts before %s can touch cookies", async (method) => {
    const params = { browserContextId: "foreign-context",
      ...(method === "Storage.setCookies" ? { cookies: [] } : {}) };
    expect(await call(method, params)).toMatchObject({ error: {
      message: "Cookie browser context does not match this profile.",
    } });
    expect(mock.debugger.sendCommand.mock.calls.map(([, name]) => name))
      .toEqual(["Target.getTargetInfo"]);
  },
);

it("validates an explicit matching context and removes it from tab parameters", async () => {
  await call("Storage.setCookies", { browserContextId: "profile-context", cookies: [] });
  expect(mock.debugger.sendCommand).toHaveBeenLastCalledWith(
    { tabId: 7 }, "Network.setCookies", { cookies: [] });
});

it("preserves cookie attributes and partition metadata in both directions", async () => {
  const cookie = { name: "fixture", value: "SYNTHETIC_COOKIE", domain: "fixture.test",
    path: "/", secure: true, httpOnly: true, sameSite: "None", expires: 1900000000,
    partitionKey: { topLevelSite: "https://top.test", hasCrossSiteAncestor: true } };
  await call("Storage.setCookies", { cookies: [cookie] });
  expect(mock.debugger.sendCommand).toHaveBeenLastCalledWith(
    { tabId: 7 }, "Network.setCookies", { cookies: [cookie] });
  mock.debugger.sendCommand.mockResolvedValue({ cookies: [cookie] });
  expect(await call("Storage.getCookies"))
    .toMatchObject({ payload: { cookies: [cookie] } });
});

it("rejects a missing context identity rather than accepting a client supplied one", async () => {
  mock.debugger.sendCommand.mockResolvedValue({ targetInfo: {} });
  expect(await call("Storage.clearCookies", { browserContextId: "foreign" }))
    .toHaveProperty("error");
  expect(mock.debugger.sendCommand).toHaveBeenCalledTimes(1);
});

it("does not echo malformed cookie values through schema errors", async () => {
  const result = await call("Storage.setCookies", {
    cookies: ["PRIVATE_SYNTHETIC_VALUE"],
  });
  expect(result).toHaveProperty("error");
  expect(JSON.stringify(result)).not.toContain("PRIVATE_SYNTHETIC_VALUE");
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
});

it("rejects child sessions and never falls back after a native failure", async () => {
  expect(await call("Storage.getCookies", {}, "child"))
    .toHaveProperty("error");
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
  mock.debugger.sendCommand.mockRejectedValue(new Error("Native cookie read failed."));
  expect(await call("Storage.getCookies"))
    .toMatchObject({ error: { message: "Native cookie read failed." } });
  expect(mock.debugger.sendCommand).toHaveBeenCalledTimes(1);
});
