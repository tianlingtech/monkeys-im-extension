import { describe, expect, it } from "vitest";

import type { CdpCommandFrame } from "@mie/tool-defs/native-protocol";

import {
  BrowserModel,
  type CdpMessage,
} from "../src/relay/browser-model.js";
import { CdpDispatcher } from "../src/relay/cdp-dispatcher.js";

const downloadEvents = [
  {
    method: "Page.downloadWillBegin",
    expected: "Browser.downloadWillBegin",
    params: {
      frameId: "frame-1", guid: "download-1",
      url: "http://localhost/report.txt", suggestedFilename: "report.txt",
      extra: { preserved: true },
    },
  },
  ...["inProgress", "completed", "canceled"].map((state) => ({
    method: "Page.downloadProgress",
    expected: "Browser.downloadProgress",
    params: { guid: "download-1", totalBytes: 21, receivedBytes: 21, state },
  })),
];

describe("BrowserModel", () => {
  it.each([undefined, "child-1"])(
    "forwards download events from session %s to the root without changing fields",
    async (childSessionId) => {
      const harness = createModelHarness();
      harness.model.initialize({ tabs: [{ tabId: 1 }] });
      await harness.model.enableAutoAttach();
      const tabSessionId = harness.messages[0]?.params?.sessionId;
      harness.model.onDebuggerEvent({ tabId: 1 }, "Target.attachedToTarget", {
        sessionId: "child-1", targetInfo: { targetId: "frame-1", type: "iframe" },
      });
      const source = { tabId: 1, sessionId: childSessionId };

      for (const { method, expected, params } of downloadEvents) {
        harness.model.onDebuggerEvent(source, method, params);
        const event = harness.messages.at(-1);
        expect(event).toEqual({ method: expected, params });
        expect(event).not.toHaveProperty("sessionId");
        expect(event?.params).toBe(params);
      }
      const navigation = { frame: { id: "frame-1", url: "http://localhost/" } };
      harness.model.onDebuggerEvent(source, "Page.frameNavigated", navigation);
      expect(harness.messages.at(-1)).toEqual({
        sessionId: childSessionId ?? tabSessionId,
        method: "Page.frameNavigated", params: navigation,
      });
    },
  );

  it("attaches initial tabs and handles create and close", async () => {
    const harness = createModelHarness();
    harness.model.initialize({
      tabs: [
        { tabId: 1, url: "about:blank", title: "One", active: false },
        { tabId: 2, url: "about:blank", title: "Two", active: false },
      ],
    });

    await harness.model.enableAutoAttach();
    const attached = harness.messages.filter((message) => {
      return message.method === "Target.attachedToTarget";
    });
    expect(attached).toHaveLength(2);

    const created = await harness.model.createTarget("https://example.com");
    expect(created).toEqual({ targetId: "target-3" });
    await expect(harness.model.getBrowserVersion()).resolves.toMatchObject({
      product: "Chrome/152.0.0.0",
    });
    await expect(harness.model.closeTarget(created.targetId)).resolves.toEqual({
      success: true,
    });
    harness.model.onTabRemoved(3);
    expect(harness.messages.at(-1)).toMatchObject({
      method: "Target.detachedFromTarget",
      params: { targetId: "target-3" },
    });
  });

  it("routes relay, child, browser, and unknown sessions", async () => {
    const harness = createModelHarness();
    harness.model.initialize({
      tabs: [{ tabId: 1, url: "about:blank", active: false }],
    });
    await harness.model.enableAutoAttach();
    const attached = harness.messages.find((message) => {
      return message.method === "Target.attachedToTarget";
    });
    const sessionId = String(attached?.params?.sessionId);

    await harness.model.sendCommand(sessionId, "Runtime.evaluate", {
      expression: "1+1",
    });
    harness.model.onDebuggerEvent(
      { tabId: 1 },
      "Target.attachedToTarget",
      { sessionId: "child-1", targetInfo: { targetId: "worker-1" } },
    );
    await harness.model.sendCommand("child-1", "Runtime.evaluate", {
      expression: "2+2",
    });
    await harness.model.sendBrowserCommand("Storage.getCookies", {});
    harness.model.onDebuggerEvent(
      { tabId: 1, sessionId: "child-1" },
      "Runtime.consoleAPICalled",
      {},
    );

    const relayCommand = harness.commands.find((entry) => {
      return entry.params.method === "Runtime.evaluate";
    });
    const childCommand = harness.commands.find((entry) => {
      const target = entry.params.target as { sessionId?: string } | undefined;
      return target?.sessionId === "child-1";
    });
    expect(relayCommand?.params.target).toEqual({ tabId: 1 });
    expect(childCommand?.params.target).toEqual({
      tabId: 1,
      sessionId: "child-1",
    });
    expect(harness.messages.at(-1)?.sessionId).toBe("child-1");
    await expect(
      harness.model.sendCommand("missing", "Runtime.evaluate", {}),
    ).rejects.toThrow("No tab found for sessionId: missing");
  });

  it("drops only tabs that fail auto-attach", async () => {
    const messages: CdpMessage[] = [];
    const errors: unknown[] = [];
    const attachedTabs: number[] = [];
    const send = async (
      command: CdpCommandFrame["command"],
      params: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      const target = params.target as { tabId?: number } | undefined;
      if (command === "chrome.debugger.attach") {
        attachedTabs.push(target?.tabId ?? 0);
        if (target?.tabId === 1) {
          throw new Error("Another debugger is already attached");
        }
      }
      if (params.method === "Target.getTargetInfo") {
        return {
          targetInfo: {
            targetId: `target-${target?.tabId}`,
            type: "page",
            title: "",
            url: "about:blank",
          },
        };
      }
      if (params.method === "Browser.getVersion") {
        return { product: "Chrome/152", userAgent: "Chrome/152" };
      }
      return {};
    };
    const model = new BrowserModel(
      send,
      (message) => messages.push(message),
      (error) => errors.push(error),
      undefined,
      () => undefined,
    );
    model.initialize({ tabs: [{ tabId: 1 }, { tabId: 2 }] });

    await expect(model.enableAutoAttach()).resolves.toBeUndefined();
    await model.enableAutoAttach();

    expect(attachedTabs).toEqual([1, 2]);
    expect(errors).toHaveLength(1);
    expect(
      messages.filter((message) => message.method === "Target.attachedToTarget"),
    ).toHaveLength(1);
  });

  it("derives a product from userAgent after version command failure", async () => {
    const errors: unknown[] = [];
    const targets: unknown[] = [];
    let cached: Record<string, unknown> | undefined;
    const send = async (
      command: CdpCommandFrame["command"],
      params: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      if (command === "chrome.debugger.attach") {
        return {};
      }
      if (params.method === "Target.getTargetInfo") {
        return {
          targetInfo: {
            targetId: "target-1",
            type: "page",
            title: "",
            url: "about:blank",
          },
        };
      }
      if (params.method === "Browser.getVersion") {
        throw new Error("Browser command is unavailable");
      }
      if (params.method === "Runtime.evaluate") {
        targets.push(params.target);
        return {
          result: {
            value: "Mozilla/5.0 Chrome/152.0.7977.82 Safari/537.36",
          },
        };
      }
      return {};
    };
    const model = new BrowserModel(
      send,
      () => undefined,
      (error) => errors.push(error),
      undefined,
      (version) => {
        cached = version;
      },
    );
    model.initialize({ tabs: [{ tabId: 1 }] });

    await model.enableAutoAttach();

    expect(cached).toMatchObject({
      product: "Chrome/152.0.7977.82",
      userAgent: expect.stringContaining("Chrome/152.0.7977.82"),
    });
    expect(targets).toEqual([{ tabId: 1, browser: true }]);
    expect(errors).toHaveLength(1);
  });
});

describe("CdpDispatcher", () => {
  it("does not forward Browser.setDownloadBehavior", async () => {
    const harness = createModelHarness();
    const dispatcher = new CdpDispatcher(harness.model);

    await expect(dispatcher.dispatch({
      id: 1, method: "Browser.setDownloadBehavior",
      params: { behavior: "allowAndName", downloadPath: "/tmp/downloads" },
    })).resolves.toEqual({ id: 1, sessionId: undefined, result: {} });
    expect(harness.commands).toEqual([]);
  });

  it("handles root commands and returns protocol-shaped errors", async () => {
    const harness = createModelHarness();
    harness.model.initialize({ tabs: [] });
    const dispatcher = new CdpDispatcher(harness.model);

    await expect(
      dispatcher.dispatch({ id: 1, method: "Browser.getVersion", params: {} }),
    ).resolves.toMatchObject({
      id: 1,
      result: { protocolVersion: "1.3", product: "Chrome/mie-relay" },
    });
    await expect(
      dispatcher.dispatch({ id: 2, method: "Storage.getCookies", params: {} }),
    ).resolves.toMatchObject({
      id: 2,
      error: { message: expect.stringContaining("No attached tab") },
    });
    await expect(
      dispatcher.dispatch({
        id: 3,
        sessionId: "missing",
        method: "Runtime.evaluate",
        params: {},
      }),
    ).resolves.toMatchObject({
      id: 3,
      sessionId: "missing",
      error: { message: "No tab found for sessionId: missing" },
    });
  });
});

interface CommandEntry {
  command: CdpCommandFrame["command"];
  params: Record<string, unknown>;
}

function createModelHarness(): {
  commands: CommandEntry[];
  messages: CdpMessage[];
  model: BrowserModel;
} {
  const commands: CommandEntry[] = [];
  const messages: CdpMessage[] = [];
  const send = async (
    command: CdpCommandFrame["command"],
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    commands.push({ command, params });
    if (command === "chrome.tabs.create") {
      return {
        id: 3,
        index: 0,
        windowId: 1,
        active: false,
        pinned: false,
        url: "https://example.com",
      };
    }
    if (
      command === "chrome.debugger.sendCommand" &&
      params.method === "Target.getTargetInfo"
    ) {
      const target = params.target as { tabId: number };
      return {
        targetInfo: {
          targetId: `target-${target.tabId}`,
          type: "page",
          title: "",
          url: "about:blank",
        },
      };
    }
    if (
      command === "chrome.debugger.sendCommand" &&
      params.method === "Browser.getVersion"
    ) {
      return {
        product: "Chrome/152.0.0.0",
        userAgent: "Chrome/152",
      };
    }
    return {};
  };
  return {
    commands,
    messages,
    model: new BrowserModel(
      send,
      (message) => messages.push(message),
      () => undefined,
      undefined,
      () => undefined,
    ),
  };
}
