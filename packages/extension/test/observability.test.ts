import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ReadConsoleMessagesInputSchema as ConsoleSchema,
  ReadNetworkRequestsInputSchema as NetworkSchema,
} from "@mie/tool-defs/schemas";

import { createChromeMock } from "./chrome-mock.js";

let chromeMock: ReturnType<typeof createChromeMock>;
let handlers: typeof import("../src/tools/observability.js");

beforeEach(async () => {
  vi.resetModules();
  chromeMock = createChromeMock();
  vi.stubGlobal("chrome", chromeMock);
  handlers = await import("../src/tools/observability.js");
});

async function consoleRead(args: Record<string, unknown> = {}) {
  const result = await handlers.readConsoleMessages(
    ConsoleSchema.parse({ tabId: 1, ...args }),
  );
  return JSON.parse(result.content);
}

async function networkRead(args: Record<string, unknown> = {}) {
  const result = await handlers.readNetworkRequests(
    NetworkSchema.parse({ tabId: 1, ...args }),
  );
  return JSON.parse(result.content);
}

function emit(method: string, params: object, tabId = 1, sessionId?: string) {
  chromeMock.debugger.onEvent.emit({ tabId, sessionId }, method, params);
}

function log(text: string, type = "log", tabId = 1) {
  emit("Runtime.consoleAPICalled", {
    type, args: [{ type: "string", value: text }],
    stackTrace: { callFrames: [{ url: "http://fixture/page" }] },
  }, tabId);
}

function request(requestId: string, url = "/api", extra = {}) {
  emit("Network.requestWillBeSent", {
    requestId, request: { method: "GET", url, headers: { secret: "hidden" } },
    ...extra,
  });
}

describe("console observation", () => {
  it("starts lazily with deduplication and tab/session isolation", async () => {
    log("before");
    await Promise.all([consoleRead(), consoleRead(), consoleRead()]);
    const calls = chromeMock.debugger.sendCommand.mock.calls;
    expect(calls.filter((call) => call[1] === "Runtime.enable")).toHaveLength(1);
    expect(calls.some((call) => call[1] === "Network.enable")).toBe(false);
    log("one");
    log("other", "log", 2);
    emit("Runtime.consoleAPICalled", {
      type: "log", args: [{ type: "string", value: "child" }],
    }, 1, "child");
    expect((await consoleRead()).entries.map((entry: { text: string }) => entry.text))
      .toEqual(["one"]);
  });

  it("filters fields, returns latest and clears all matches", async () => {
    await consoleRead();
    log("Alpha");
    log("Beta", "error");
    log("[.* literal", "warning");
    log("last", "error");
    expect((await consoleRead({ pattern: "ALPHA" })).entries[0].text).toBe("Alpha");
    expect((await consoleRead({ pattern: "[.*" })).entries).toHaveLength(1);
    const errors = await consoleRead({ onlyErrors: true, limit: 1, clear: true });
    expect(errors.entries[0].text).toBe("last");
    expect(errors.omitted).toBe(1);
    expect((await consoleRead()).entries).toEqual([]);
    log("after clear");
    expect((await consoleRead()).entries).toHaveLength(1);
  });

  it("captures exceptions, primitive values and remote descriptions", async () => {
    await consoleRead();
    emit("Runtime.consoleAPICalled", {
      type: "assert", args: [
        { type: "number", value: 42 }, { type: "object", value: null },
        { type: "undefined" }, { type: "object", description: "Object" },
        { type: "number", unserializableValue: "NaN" },
      ],
    });
    emit("Runtime.exceptionThrown", {
      exceptionDetails: {
        text: "Uncaught", url: "http://fixture/fail",
        exception: { type: "object", description: "Error: sentinel" },
      },
    });
    const { entries } = await consoleRead({ onlyErrors: true });
    expect(entries[0].text).toBe("42 null undefined Object NaN");
    expect(entries[1]).toMatchObject({
      text: "Error: sentinel", level: "exception", url: "http://fixture/fail",
    });
  });

  it("bounds buffers and JSON output, exposes malformed events", async () => {
    await consoleRead();
    for (let index = 0; index < 510; index += 1) {
      log(`${index}:` + "x".repeat(2000));
    }
    emit("Runtime.consoleAPICalled", { type: "log", args: "bad" });
    const result = await handlers.readConsoleMessages(
      ConsoleSchema.parse({ tabId: 1, limit: 200 }),
    );
    const snapshot = JSON.parse(result.content);
    expect(result.content.length).toBeLessThanOrEqual(50_000);
    expect(snapshot.dropped).toBe(10);
    expect(snapshot.invalidEvents).toBe(1);
    expect(snapshot.omitted + snapshot.entries.length).toBe(500);
    expect(snapshot.entries.at(-1).text).toMatch(/^509:.*truncated\]$/);
    expect(snapshot.entries[0].text.length).toBeLessThanOrEqual(1024);
  });
});

describe("network observation", () => {
  it("reports durationMs once a request finishes or fails", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    await networkRead();
    request("slow", "/slow");
    request("open", "/open");
    request("bad", "/bad");
    now.mockReturnValue(6400);
    emit("Network.loadingFinished", { requestId: "slow" });
    emit("Network.loadingFailed", { requestId: "bad", errorText: "net::ERR_FAILED" });
    const { entries } = await networkRead();
    now.mockRestore();
    expect(entries[0]).toMatchObject({ url: "/slow", durationMs: 5400 });
    expect(entries[1]).not.toHaveProperty("durationMs");
    expect(entries[2]).toMatchObject({ state: "failed", durationMs: 5400 });
    expect(entries[0]).not.toHaveProperty("finishedAt");
  });

  it("correlates response, completion, failure and redirect hops", async () => {
    await networkRead();
    request("a", "/old");
    request("a", "/new", { redirectResponse: { status: 302 } });
    emit("Network.responseReceived", {
      requestId: "a", response: { status: 404, mimeType: "text/html" },
    });
    emit("Network.loadingFinished", { requestId: "a" });
    request("b", "/fail");
    emit("Network.loadingFailed", { requestId: "b", errorText: "net::ERR_FAILED" });
    const { entries } = await networkRead();
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ url: "/old", status: 302, state: "redirected" });
    expect(entries[1]).toMatchObject({ url: "/new", status: 404, state: "finished" });
    expect(entries[2]).toMatchObject({ state: "failed", errorText: "net::ERR_FAILED" });
    expect(JSON.stringify(entries)).not.toContain("secret");
    expect((await networkRead({ urlPattern: "/NEW" })).entries).toEqual([]);
  });

  it("does not resurrect cleared or evicted requests on late updates", async () => {
    await networkRead();
    await consoleRead();
    log("keep");
    request("a", "/one");
    request("b", "/two");
    const cleared = await networkRead({ urlPattern: "/one", clear: true });
    expect(cleared.entries).toHaveLength(1);
    emit("Network.loadingFailed", { requestId: "a", errorText: "late" });
    expect((await networkRead()).entries).toEqual([]);
    expect((await consoleRead()).entries).toHaveLength(1);
    for (let index = 0; index < 501; index += 1) {
      request(String(index));
    }
    emit("Network.loadingFinished", { requestId: "0" });
    const result = await networkRead({ limit: 200 });
    expect(result.dropped).toBe(1);
    expect(result.entries.every((entry: { state: string }) =>
      entry.state === "pending",
    )).toBe(true);
  });
});

describe("observation lifetime", () => {
  it("keeps navigation history and clears on root detach or tab close", async () => {
    await consoleRead();
    log("keep across navigation");
    chromeMock.tabs.onUpdated.emit(
      1, { url: "http://new.example" }, { id: 1 } as never,
    );
    chromeMock.debugger.onDetach.emit({ tabId: 1, sessionId: "child" }, "closed");
    expect((await consoleRead()).entries).toHaveLength(1);
    chromeMock.debugger.onDetach.emit({ tabId: 1 }, "canceled_by_user");
    expect((await consoleRead()).entries).toEqual([]);
    log("close");
    chromeMock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
    expect((await consoleRead()).entries).toEqual([]);
  });

  it("retries enable failure without retaining partial events", async () => {
    const failure = vi.spyOn(chromeMock.debugger, "sendCommand");
    failure.mockImplementation(async (_source, method) => {
      if (method === "Runtime.enable") {
        log("partial");
        throw new Error("enable rejected");
      }
      return {};
    });
    await expect(consoleRead()).rejects.toThrow("enable rejected");
    failure.mockResolvedValue({});
    expect((await consoleRead()).entries).toEqual([]);
  });

  it("rejects pending enable after detach without reviving cache", async () => {
    let finish!: (value: object) => void;
    let started!: () => void;
    const enabling = new Promise<void>((resolve) => { started = resolve; });
    chromeMock.debugger.sendCommand.mockImplementation(async (_source, method) => {
      if (method !== "Runtime.enable") return {};
      started();
      return await new Promise<object>((resolve) => { finish = resolve; });
    });
    const pending = consoleRead();
    const rejected = expect(pending).rejects.toThrow("Observation ended");
    await enabling;
    chromeMock.debugger.onDetach.emit({ tabId: 1 }, "canceled_by_user");
    finish({});
    await rejected;
    chromeMock.debugger.sendCommand.mockResolvedValue({});
    expect((await consoleRead()).entries).toEqual([]);
  });
});
