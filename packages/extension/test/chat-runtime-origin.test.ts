import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockChromeEvent } from "./chrome-mock.js";
import { CHAT_PORT } from "../src/chat/protocol.js";
import { SERVER_STORAGE_KEY } from "../src/chat/server-origin.js";

const sessions = vi.hoisted(
  () =>
    [] as {
      origin: string;
      command: ReturnType<typeof vi.fn>;
      dispose: ReturnType<typeof vi.fn>;
    }[],
);
vi.mock("../src/chat/session.js", () => ({
  ChatSession: class {
    command = vi.fn(async () => {});
    dispose = vi.fn(async () => {});
    constructor(
      _emit: unknown,
      readonly origin: string,
    ) {
      sessions.push(this);
    }
  },
}));
import { startChatRuntime } from "../src/chat/runtime.js";
import manifest from "../manifest.json";

afterEach(() => vi.unstubAllGlobals());

it("registers and opens a panel only for the clicked tab", () => {
  const onClicked = new MockChromeEvent<[{ id: number }]>();
  const setOptions = vi.fn(
    (_options: chrome.sidePanel.PanelOptions, done: () => void) => done(),
  );
  const open = vi.fn(async () => {});
  vi.stubGlobal("chrome", {
    action: { onClicked },
    runtime: { onConnect: new MockChromeEvent<[chrome.runtime.Port]>() },
    sidePanel: { setOptions, open, setPanelBehavior: vi.fn(async () => {}) },
  });
  startChatRuntime();
  expect(manifest).not.toHaveProperty("side_panel.default_path");
  expect(setOptions).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  onClicked.emit({ id: 12 });
  expect(setOptions).toHaveBeenCalledExactlyOnceWith(
    { tabId: 12, path: "sidepanel.html", enabled: true },
    expect.any(Function),
  );
  expect(open).toHaveBeenCalledExactlyOnceWith({ tabId: 12 });
});

describe("runtime origin changes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessions.length = 0;
  });

  it("stops the old session before accepting new-origin commands", async () => {
    let origin = "https://a.example.test";
    const onConnect = new MockChromeEvent<[chrome.runtime.Port]>();
    const onChanged = new MockChromeEvent<
      [Record<string, chrome.storage.StorageChange>, string]
    >();
    vi.stubGlobal("chrome", {
      runtime: {
        id: "mie-test",
        onConnect,
        getURL: (file: string) => `chrome-extension://mie-test/${file}`,
      },
      storage: {
        onChanged,
        local: {
          get: vi.fn(async () => ({
            [SERVER_STORAGE_KEY]: { origin },
          })),
        },
      },
      action: { onClicked: new MockChromeEvent<[chrome.tabs.Tab]>() },
      sidePanel: { setPanelBehavior: vi.fn(async () => {}) },
    });
    const port = () => ({
      name: CHAT_PORT,
      sender: { id: "mie-test", url: "chrome-extension://mie-test/sidepanel.html" },
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: new MockChromeEvent<[unknown]>(),
      onDisconnect: new MockChromeEvent<[]>(),
    });
    startChatRuntime();
    const a = port();
    onConnect.emit(a as unknown as chrome.runtime.Port);
    a.onMessage.emit({ type: "initialize", windowId: 1 });
    await vi.waitFor(() => expect(sessions[0]?.command).toHaveBeenCalledOnce());
    expect(sessions[0]!.origin).toBe("https://a.example.test");
    origin = "https://b.example.test";
    onChanged.emit({ [SERVER_STORAGE_KEY]: { newValue: { origin } } }, "local");
    expect(sessions[0]!.dispose).toHaveBeenCalledOnce();
    expect(a.disconnect).toHaveBeenCalledOnce();
    a.onMessage.emit({ type: "login" });
    const b = port();
    onConnect.emit(b as unknown as chrome.runtime.Port);
    b.onMessage.emit({ type: "initialize", windowId: 1 });
    await vi.waitFor(() => expect(sessions[1]?.command).toHaveBeenCalledOnce());
    expect(sessions[1]!.origin).toBe("https://b.example.test");
    expect(sessions[0]!.command).toHaveBeenCalledOnce();
  });

  it("does not create a session after settings change during async initialization", async () => {
    let resolve!: (value: unknown) => void;
    const get = new Promise((done) => {
      resolve = done;
    });
    const onConnect = new MockChromeEvent<[chrome.runtime.Port]>();
    const onChanged = new MockChromeEvent<
      [Record<string, chrome.storage.StorageChange>, string]
    >();
    vi.stubGlobal("chrome", {
      runtime: {
        id: "mie-test",
        onConnect,
        getURL: (file: string) => `chrome-extension://mie-test/${file}`,
      },
      storage: { onChanged, local: { get: vi.fn(() => get) } },
      action: { onClicked: new MockChromeEvent<[chrome.tabs.Tab]>() },
      sidePanel: { setPanelBehavior: vi.fn(async () => {}) },
    });
    startChatRuntime();
    const port = {
      name: CHAT_PORT,
      sender: { id: "mie-test", url: "chrome-extension://mie-test/sidepanel.html" },
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: new MockChromeEvent<[unknown]>(),
      onDisconnect: new MockChromeEvent<[]>(),
    };
    onConnect.emit(port as unknown as chrome.runtime.Port);
    onChanged.emit(
      { [SERVER_STORAGE_KEY]: { newValue: { origin: "https://b.example.test" } } },
      "local",
    );
    resolve({ [SERVER_STORAGE_KEY]: { origin: "https://a.example.test" } });
    await Promise.resolve();
    await Promise.resolve();
    expect(port.disconnect).toHaveBeenCalledOnce();
    expect(sessions).toHaveLength(0);
  });
});
