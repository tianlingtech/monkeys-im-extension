import { describe, expect, it } from "vitest";

import {
  CdpCommandFrameSchema,
  CdpEventFrameSchema,
  CdpResultFrameSchema,
  NativeIncomingFrameSchema,
  NativeOutgoingFrameSchema,
  RelayStateFrameSchema,
} from "../src/native-protocol.js";
import { getBridgeCdpEndpointPath } from "../src/socket-path.js";

describe("native CDP protocol", () => {
  it("accepts the five commands and rejects unknown commands", () => {
    expect(
      CdpCommandFrameSchema.parse({
        id: "1",
        type: "cdp_command",
        command: "chrome.debugger.sendCommand",
        params: { target: { tabId: 7 }, method: "Runtime.evaluate" },
      }),
    ).toMatchObject({ command: "chrome.debugger.sendCommand" });
    expect(
      CdpCommandFrameSchema.safeParse({
        id: "1",
        type: "cdp_command",
        command: "chrome.tabs.list",
        params: {},
      }).success,
    ).toBe(false);
  });

  it("accepts the four events and rejects unknown events", () => {
    expect(
      CdpEventFrameSchema.safeParse({
        type: "cdp_event",
        event: "chrome.tabs.onCreated",
        params: { tab: { id: 7 } },
      }).success,
    ).toBe(true);
    expect(
      CdpEventFrameSchema.safeParse({
        type: "cdp_event",
        event: "chrome.tabs.onUpdated",
        params: {},
      }).success,
    ).toBe(false);
  });

  it("keeps result payload and error mutually exclusive", () => {
    expect(
      CdpResultFrameSchema.safeParse({
        id: "1",
        type: "cdp_result",
        payload: {},
        error: { message: "Failure." },
      }).success,
    ).toBe(false);
  });

  it("classifies bridge and extension directions", () => {
    expect(
      NativeOutgoingFrameSchema.safeParse({
        type: "relay_state",
        connected: true,
      }).success,
    ).toBe(true);
    expect(
      RelayStateFrameSchema.safeParse({
        type: "relay_state",
        connected: true,
        unexpected: true,
      }).success,
    ).toBe(false);
    expect(
      NativeIncomingFrameSchema.safeParse({
        id: "1",
        type: "cdp_result",
        payload: {},
      }).success,
    ).toBe(true);
  });

  it("derives the endpoint discovery path", () => {
    expect(getBridgeCdpEndpointPath({ tmpDir: "/tmp", uid: 42 })).toBe(
      "/tmp/mie-bridge/42/cdp.json",
    );
  });
});
