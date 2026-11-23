import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handler: vi.fn(),
  query: vi.fn(),
  get: vi.fn(),
  debug: vi.fn(),
}));
vi.mock("../src/tools/index.js", () => ({
  TOOL_HANDLERS: new Map([
    ["read_page", mocks.handler],
    ["computer", mocks.handler],
    ["tabs_create", mocks.handler],
    ["tabs_close", mocks.handler],
  ]),
}));
vi.mock("../src/tools/tabs.js", () => ({ isManagedTab: () => false }));
vi.mock("../src/tools/tab-activity.js", () => ({
  withToolActivity: (
    _name: unknown,
    _args: unknown,
    _timeout: unknown,
    execute: () => unknown,
  ) => execute(),
}));
vi.mock("../src/debugger.js", () => ({ debuggerManager: { send: mocks.debug } }));
import {
  BrowserScope,
  browserArgs,
  browserUrlAllowed,
  isReadOnlyBrowserTool,
} from "../src/chat/browser-tools.js";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("chrome", { tabs: { query: mocks.query, get: mocks.get } });
  mocks.query.mockResolvedValue([{ id: 7, url: "https://example.test/" }]);
  mocks.get.mockImplementation(async (id: number) => ({
    id,
    url: "https://example.test/?access_token=url-canary",
    title: "Shared page",
  }));
  mocks.handler.mockResolvedValue({ content: "page content" });
  mocks.debug.mockResolvedValue({ result: { type: "undefined" } });
});

describe("chat browser authorization", () => {


  it("rejects unrelated tabs before invoking the handler", async () => {
    const scope = new BrowserScope();
    await scope.shareCurrent(1);
    await expect(
      scope.execute("mie_read_page", { tabId: 9 }, new AbortController().signal, true),
    ).rejects.toThrow("not shared");
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("returns only shared tabs with redacted authentication URLs", async () => {
    const scope = new BrowserScope();
    await scope.shareCurrent(1);
    const result = await scope.execute(
      "mie_tabs_context",
      {},
      new AbortController().signal,
      true,
    );
    expect(result).toMatchObject({ tabs: [{ id: 7 }] });
    expect(JSON.stringify(result)).not.toContain("url-canary");
  });

  it("revokes old scope before the next user turn", async () => {
    const scope = new BrowserScope();
    await scope.shareCurrent(1);
    scope.clear();
    mocks.query.mockResolvedValue([{ id: 8, url: "https://example.test/new" }]);
    await scope.shareCurrent(1);
    await expect(
      scope.execute("mie_read_page", { tabId: 7 }, new AbortController().signal, true),
    ).rejects.toThrow("not shared");
    const result = await scope.execute(
      "mie_tabs_context",
      {},
      new AbortController().signal,
      true,
    );
    expect(result).toMatchObject({ tabs: [{ id: 8 }] });
  });

  it("rejects cross-profile, arbitrary code and file output fields", () => {
    expect(() =>
      browserArgs("mie_read_page", { tabId: 7, profile: "other" }),
    ).toThrow();
    expect(() =>
      browserArgs("mie_computer", {
        tabId: 7,
        action: "screenshot",
        savePath: "/tmp/secret.png",
      }),
    ).toThrow();
    expect(() =>
      browserArgs("mie_navigate", { tabId: 7, url: "javascript:alert(1)" }),
    ).toThrow();
    expect(() =>
      browserArgs("mie_tabs_context", { code: "document.cookie" }),
    ).toThrow();
  });

  it.each([
    "chrome://settings",
    "file:///tmp/file",
    "https://user:pass@example.test/",
    "https://monkeys.im/account/cli-auth?code=canary",
    "https://monkeys.im/account/mie-auth?code=canary",
  ])("blocks %s", (url) => {
    expect(browserUrlAllowed(url)).toBe(false);
  });

  it("rechecks a shared tab after navigation to a protected browser page", async () => {
    const scope = new BrowserScope();
    await scope.shareCurrent(1);
    mocks.get.mockResolvedValue({ id: 7, url: "chrome://extensions" });
    await expect(
      scope.execute("mie_read_page", { tabId: 7 }, new AbortController().signal, true),
    ).rejects.toThrow("cannot be accessed");
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("fails closed when screenshot masks cannot be installed", async () => {
    const scope = new BrowserScope();
    await scope.shareCurrent(1);
    mocks.debug.mockResolvedValue({ exceptionDetails: { text: "failure" } });
    await expect(
      scope.execute(
        "mie_computer",
        { tabId: 7, action: "screenshot" },
        new AbortController().signal,
        true,
      ),
    ).rejects.toThrow("无法遮挡");
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("does not read screenshots for non-vision models or after cancellation", async () => {
    const scope = new BrowserScope();
    await scope.shareCurrent(1);
    await expect(
      scope.execute(
        "mie_computer",
        { tabId: 7, action: "screenshot" },
        new AbortController().signal,
        false,
      ),
    ).rejects.toThrow("cannot read images");
    const controller = new AbortController();
    controller.abort();
    await expect(
      scope.execute("mie_read_page", { tabId: 7 }, controller.signal, true),
    ).rejects.toThrow();
    expect(mocks.handler).not.toHaveBeenCalled();
  });
});


describe("browser operation gate", () => {
  it.each(["click", "type", "key", "scroll", "wait"])(
    "requires approval for computer %s", (action) => {
      expect(isReadOnlyBrowserTool("mie_computer", { action })).toBe(false);
    },
  );

  it("allows only the read allowlist", () => {
    expect(isReadOnlyBrowserTool("mie_computer", { action: "screenshot" })).toBe(true);
    expect(isReadOnlyBrowserTool("mie_read_page", {})).toBe(true);
    expect(isReadOnlyBrowserTool("mie_navigate", {})).toBe(false);
    expect(isReadOnlyBrowserTool("mie_tabs_create", {})).toBe(false);
    expect(isReadOnlyBrowserTool("mie_tabs_close", {})).toBe(false);
    expect(isReadOnlyBrowserTool("mie_form_input", {})).toBe(false);
  });

  async function scope() {
    mocks.handler.mockClear();
    mocks.query.mockResolvedValue([{ id: 7, url: "https://example.test/" }]);
    mocks.get.mockResolvedValue({ id: 7, url: "https://example.test/" });
    const browser = new BrowserScope();
    await browser.shareCurrent(1);
    return browser;
  }

  it("fails closed without an approval callback", async () => {
    const browser = await scope();
    await expect(browser.execute("mie_computer", { tabId: 7, action: "click",
      coordinate: [10, 20] }, new AbortController().signal, true))
      .rejects.toThrow("requires user approval");
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("does not execute before approval and rechecks URL afterward", async () => {
    const browser = await scope();
    let approve!: () => void;
    const request = vi.fn(() => new Promise<void>((resolve) => { approve = resolve; }));
    const pending = browser.execute("mie_computer", { tabId: 7,
      action: "click", coordinate: [10, 20] },
      new AbortController().signal, true, request);
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(mocks.handler).not.toHaveBeenCalled();
    mocks.get.mockResolvedValue({ id: 7, url: "https://example.test/changed" });
    approve();
    await expect(pending).rejects.toThrow("Page changed");
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("executes the approved parameters once", async () => {
    const browser = await scope();
    const approve = vi.fn().mockResolvedValue(undefined);
    await browser.execute("mie_computer", { tabId: 7,
      action: "click", coordinate: [10, 20] },
      new AbortController().signal, true, approve);
    expect(approve).toHaveBeenCalledOnce();
    expect(mocks.handler).toHaveBeenCalledOnce();
    expect(mocks.handler.mock.calls[0][0]).toMatchObject({ coordinate: [10, 20] });
  });
});

describe("tab creation context discovery", () => {
  const signal = () => new AbortController().signal;
  const create = (browser: BrowserScope, approve?: () => Promise<void>) =>
    browser.execute("mie_tabs_create", { url: "https://example.test/" },
      signal(), true, approve);

  it("rejects a premature new tab before approval or creation", async () => {
    const browser = new BrowserScope();
    await browser.shareCurrent(1);
    const approve = vi.fn().mockResolvedValue(undefined);
    await expect(create(browser, approve)).rejects.toThrow("mie_tabs_context");
    expect(approve).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("allows discovered page reads without approval", async () => {
    mocks.get.mockResolvedValue({ id: 7, url: "https://example.test/task" });
    const browser = new BrowserScope();
    await browser.shareCurrent(1);
    const approve = vi.fn();
    const context = await browser.execute("mie_tabs_context", {}, signal(), true);
    expect(context).toEqual({ tabs: [{ id: 7, title: "",
      url: "https://example.test/task" }] });
    await browser.execute("mie_read_page", { tabId: 7 }, signal(), true, approve);
    expect(mocks.handler.mock.calls[0][0]).toMatchObject({ tabId: 7 });
    expect(approve).not.toHaveBeenCalled();
  });

  it("still requires confirmation after discovery, including an empty context", async () => {
    const browser = new BrowserScope();
    expect(await browser.execute("mie_tabs_context", {}, signal(), true))
      .toEqual({ tabs: [] });
    browser.beginModelStep();
    await expect(create(browser, undefined)).rejects.toThrow("requires user approval");
    const approve = vi.fn().mockRejectedValue(new Error("Denied."));
    await expect(create(browser, approve)).rejects.toThrow("Denied.");
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("creates the original target only after discovery and explicit approval", async () => {
    const browser = new BrowserScope();
    await browser.shareCurrent(1);
    await browser.execute("mie_tabs_context", {}, signal(), true);
    browser.beginModelStep();
    mocks.handler.mockResolvedValue({ tabId: 8 });
    const approve = vi.fn().mockResolvedValue(undefined);
    await create(browser, approve);
    expect(approve).toHaveBeenCalledOnce();
    expect(mocks.handler).toHaveBeenCalledExactlyOnceWith({
      url: "https://example.test/", sessionId: browser.sessionId,
    }, { timeoutMs: 30_000 });
  });

  it("resets discovery with the turn scope", async () => {
    const browser = new BrowserScope();
    await browser.shareCurrent(1);
    await browser.execute("mie_tabs_context", {}, signal(), true);
    browser.beginModelStep();
    browser.clear();
    await browser.shareCurrent(1);
    const approve = vi.fn().mockResolvedValue(undefined);
    await expect(create(browser, approve)).rejects.toThrow("mie_tabs_context");
    expect(approve).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
  });

  it("does not treat a same-batch context call as model discovery", async () => {
    const browser = new BrowserScope();
    await browser.shareCurrent(1);
    browser.beginModelStep();
    await browser.execute("mie_tabs_context", {}, signal(), true);
    const approve = vi.fn().mockResolvedValue(undefined);
    await expect(create(browser, approve)).rejects.toThrow("later model step");
    expect(approve).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
  });
});


it("separates model descriptions from executable parameters without mutation", async () => {
  mocks.get.mockResolvedValue({ id: 7, url: "https://example.test/" });
  const browser = new BrowserScope();
  await browser.shareCurrent(1);
  mocks.handler.mockClear();
  const approve = vi.fn().mockResolvedValue(undefined);
  const input = { tabId: 7, action: "click", coordinate: [10, 20],
    approvalDescription: "  Click the page button.  " };
  const before = JSON.stringify(input);
  await browser.execute("mie_computer", input, new AbortController().signal, true, approve);
  expect(approve.mock.calls[0][3]).toBe("Click the page button.");
  expect(mocks.handler.mock.calls[0][0]).not.toHaveProperty("approvalDescription");
  expect(JSON.stringify(input)).toBe(before);
});

it.each([42, null, " ", "x".repeat(501), " ".repeat(501) + "x"])(
  "rejects invalid description metadata before approval or execution", async (description) => {
    const browser = new BrowserScope();
    await browser.shareCurrent(1);
    mocks.handler.mockClear();
    const approve = vi.fn();
    await expect(browser.execute("mie_computer", { tabId: 7, action: "click",
      coordinate: [10, 20], approvalDescription: description },
      new AbortController().signal, true, approve)).rejects.toThrow();
    expect(approve).not.toHaveBeenCalled();
    expect(mocks.handler).not.toHaveBeenCalled();
  },
);
