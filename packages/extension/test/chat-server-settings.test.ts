import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockChromeEvent } from "./chrome-mock.js";
import {
  SERVER_STORAGE_KEY,
  DEFAULT_SERVER_ORIGIN,
} from "../src/chat/server-origin.js";
import { serveServerSettings } from "../src/chat/server-settings.js";

function setup(url = "chrome-extension://mie-test/options.html") {
  const values: Record<string, unknown> = {};
  const chromeMock = {
    runtime: {
      id: "mie-test",
      getURL: (name: string) => `chrome-extension://mie-test/${name}`,
    },
    storage: {
      session: { get: vi.fn(async () => ({})) },
      local: {
        get: vi.fn(async (key: string) =>
          key in values ? { [key]: values[key] } : {},
        ),
        set: vi.fn(async (next: Record<string, unknown>) => {
          Object.assign(values, next);
        }),
        remove: vi.fn(async (key: string) => {
          delete values[key];
        }),
        setAccessLevel: vi.fn(async () => {}),
      },
    },
  };
  vi.stubGlobal("chrome", chromeMock);
  const port = {
    sender: { id: "mie-test", url },
    onMessage: new MockChromeEvent<[unknown]>(),
    onDisconnect: new MockChromeEvent<[]>(),
    postMessage: vi.fn(),
    disconnect: vi.fn(),
  };
  serveServerSettings(port as unknown as chrome.runtime.Port);
  return { values, chromeMock, port };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("trusted chat server settings", () => {
  it("rejects page senders before reading or writing settings", () => {
    const { port, chromeMock } = setup("https://service.example.test/options.html");
    expect(port.disconnect).toHaveBeenCalledOnce();
    port.onMessage.emit({ type: "set", origin: "https://evil.example.test" });
    expect(chromeMock.storage.local.get).not.toHaveBeenCalled();
    expect(chromeMock.storage.local.set).not.toHaveBeenCalled();
  });

  it("normalizes and persists a manually entered server, then resets to default", async () => {
    const { port, chromeMock, values } = setup();
    port.onMessage.emit({ type: "get" });
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenLastCalledWith({
        origin: DEFAULT_SERVER_ORIGIN,
        saved: false,
        locale: "en",
      }),
    );
    port.onMessage.emit({ type: "set", origin: " https://Service.Example.test/ " });
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenLastCalledWith({
        origin: "https://service.example.test",
        saved: true,
        locale: "en",
      }),
    );
    expect(values[SERVER_STORAGE_KEY]).toEqual({
      origin: "https://service.example.test",
    });
    expect(chromeMock.storage.local.setAccessLevel).toHaveBeenCalledWith({
      accessLevel: "TRUSTED_CONTEXTS",
    });
    port.onMessage.emit({ type: "set", origin: "" });
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenLastCalledWith({
        origin: DEFAULT_SERVER_ORIGIN,
        saved: true,
        locale: "en",
      }),
    );
    expect(chromeMock.storage.local.remove).toHaveBeenCalledWith(SERVER_STORAGE_KEY);
  });

  it("rejects credentials and does not write or echo them", () => {
    const { port, chromeMock } = setup();
    port.onMessage.emit({
      type: "set",
      origin: "https://user:secret-canary@service.example.test",
    });
    expect(chromeMock.storage.local.set).not.toHaveBeenCalled();
    expect(JSON.stringify(port.postMessage.mock.calls)).not.toContain("secret-canary");
    expect(port.postMessage).toHaveBeenCalledWith({ error: expect.any(String) });
  });

  it("does not rewrite an unchanged origin", async () => {
    const { port, values, chromeMock } = setup();
    values[SERVER_STORAGE_KEY] = { origin: "https://service.example.test" };
    port.onMessage.emit({ type: "set", origin: "https://service.example.test/" });
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenCalledWith({
        origin: "https://service.example.test",
        saved: true,
        locale: "en",
      }),
    );
    expect(chromeMock.storage.local.set).not.toHaveBeenCalled();
    expect(chromeMock.storage.local.remove).not.toHaveBeenCalled();
  });

  it("lets an explicit save repair malformed stored configuration", async () => {
    const { port, values } = setup();
    values[SERVER_STORAGE_KEY] = { origin: "not-a-valid-origin" };
    port.onMessage.emit({ type: "get" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenLastCalledWith({ error: expect.any(String) }),
    );
    port.onMessage.emit({ type: "set", origin: "" });
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenLastCalledWith({
        origin: DEFAULT_SERVER_ORIGIN,
        saved: true,
        locale: "en",
      }),
    );
    expect(values[SERVER_STORAGE_KEY]).toBeUndefined();
  });
});
