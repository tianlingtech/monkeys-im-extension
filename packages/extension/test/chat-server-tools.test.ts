import { expect, it, vi } from "vitest";
import type { MonkeysApi } from "../src/chat/api.js";
import { ChatModelSchema } from "../src/chat/protocol.js";
const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../src/tools/index.js", () => ({
  TOOL_HANDLERS: new Map([["read_page", mocks.read]]),
}));
vi.mock("../src/tools/tabs.js", () => ({ isManagedTab: () => false }));
vi.mock("../src/tools/tab-activity.js", () => ({
  withToolActivity: (_name: unknown, _args: unknown, _timeout: unknown,
    execute: () => unknown) => execute(),
}));
vi.mock("../src/debugger.js", () => ({ debuggerManager: { send: vi.fn() } }));
import { StreamMessage } from "../src/chat/stream-message.js";
import { ChatRun } from "../src/chat/run.js";

function stream() {
  return new StreamMessage(vi.fn(), vi.fn(), vi.fn());
}

function tool(toolName = "webSearch", toolCallId = "remote-1") {
  return { type: "tool-input-available", toolCallId, toolName,
    input: { query: "Synthetic search." } };
}

it.each([undefined, false, true])(
  "waits for server search without local dispatch, providerExecuted=%s",
  (providerExecuted) => {
    const message = stream();
    message.accept({ ...tool(), providerExecuted });
    expect(message.pending).toEqual([]);
    message.accept({ type: "tool-output-available", toolCallId: "remote-1",
      output: { text: "Synthetic result." } });
    message.accept({ type: "text-start", id: "answer" });
    message.accept({ type: "text-delta", id: "answer", delta: "Answer." });
    message.accept({ type: "finish", finishReason: "stop" });
    expect(message.finished).toBe(true);
    expect(message.message.parts).toEqual([
      { type: "text", id: "answer", text: "Answer." },
    ]);
  },
);

it("keeps only browser calls in a mixed-step continuation", () => {
  const message = stream();
  message.accept(tool("createDocument"));
  message.accept(tool("mie_read_page", "browser-1"));
  message.accept({ type: "tool-output-available", toolCallId: "remote-1",
    output: { privateServerValue: "Do not copy to continuation." } });
  message.accept({ type: "finish", finishReason: "tool-calls" });
  expect(message.pending).toEqual([{ toolCallId: "browser-1",
    name: "mie_read_page", input: { query: "Synthetic search." } }]);
  expect(message.message.parts).toEqual([expect.objectContaining({
    toolCallId: "browser-1", type: "tool-mie_read_page",
  })]);
});

it("allows server tool failures to be handled by the remote model", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const message = stream();
    message.accept(tool());
    message.accept({ type: "tool-output-error", toolCallId: "remote-1",
      errorText: "Search failed: api_key=synthetic-private-value" });
    message.accept({ type: "finish", finishReason: "stop" });
    expect(message.pending).toEqual([]);
    expect(JSON.stringify(warn.mock.calls)).toContain("Search failed");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("synthetic-private-value");
  } finally {
    warn.mockRestore();
  }
});

it("does not turn missing server results into a successful finish", () => {
  const message = stream();
  message.accept(tool());
  expect(() => message.accept({ type: "finish", finishReason: "stop" }))
    .toThrow("Server tool result is missing");
  expect(message.finished).toBe(false);
});

it("rejects unknown browser tools and server execution of local tools", () => {
  expect(() => stream().accept(tool("mie_unknown"))).toThrow();
  expect(() => stream().accept({ ...tool("mie_read_page"),
    providerExecuted: true })).toThrow("cannot execute on the server");
  const message = stream();
  message.accept(tool("mie_read_page", "browser-1"));
  expect(() => message.accept({ type: "tool-output-available",
    toolCallId: "browser-1", output: {} })).toThrow("cannot execute on the server");
});

it("rejects duplicate or mismatched tool identities", () => {
  const message = stream();
  message.accept(tool());
  expect(() => message.accept(tool())).toThrow("Duplicate");
  expect(() => message.accept(tool("mie_read_page"))).toThrow("Duplicate");
  expect(() => message.accept({ type: "tool-output-available",
    toolCallId: "unknown", output: {} })).toThrow();
});

it("validates remote event boundaries without logging raw malformed input", () => {
  for (const invalid of ["", "x".repeat(129), 123]) {
    expect(() => stream().accept({ ...tool(), toolName: invalid })).toThrow();
  }
  const message = stream();
  message.accept(tool());
  expect(() => message.accept({ type: "tool-output-available",
    toolCallId: "remote-1" })).toThrow();
});

it("handles invalid server arguments without local execution", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const message = stream();
    message.accept({ ...tool(), type: "tool-input-error", errorText: "Bad query." });
    message.accept({ type: "finish", finishReason: "stop" });
    expect(message.pending).toEqual([]);
    expect(message.message.parts).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  } finally {
    warn.mockRestore();
  }
});

it("accepts the SDK input-error then output-error recovery sequence", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const message = stream();
    message.accept({ ...tool(), type: "tool-input-error", errorText: "Bad query." });
    message.accept({ type: "tool-output-error", toolCallId: "remote-1",
      errorText: "Bad query." });
    message.accept({ type: "text-start", id: "answer" });
    message.accept({ type: "text-delta", id: "answer", delta: "Recovered." });
    message.accept({ type: "finish", finishReason: "stop" });
    expect(message.finished).toBe(true);
    expect(message.pending).toEqual([]);
    expect(() => message.accept({ type: "tool-output-error",
      toolCallId: "remote-1", errorText: "Repeated." })).toThrow();
  } finally {
    warn.mockRestore();
  }
});

it.each([
  "Search failed. Cookie: sid=synthetic-private; other=synthetic-private",
  "Search failed. Set-Cookie: sid=synthetic-private; HttpOnly",
  "Search failed. refresh_token=synthetic-private",
  "Search failed. session=synthetic-private",
  'Search failed. {"api_key":"synthetic-private"}',
  '{"error":"Search failed.","refresh_token":"synthetic-private"}',
  'Search failed. {"session":{"value":"synthetic-private"}}',
  "Search failed. Authorization: opaque-synthetic-private",
  'Search failed. {\n  "refresh_token":\n    "synthetic-private"\n}',
  "Search failed. Cookie:\n sid=synthetic-private",
  'Search failed. response="{\\"api_key\\":\\"synthetic-private\\"}"',
  'Search failed. {"api\\u005fkey":"synthetic-private"}',
  'Search failed. {"sess\\u0069on":"synthetic-private"}',
])("keeps credentials out of remote diagnostic logs: %s", errorText => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const message = stream();
    message.accept(tool());
    message.accept({ type: "tool-output-error", toolCallId: "remote-1", errorText });
    expect(JSON.stringify(warn.mock.calls)).toContain("Search failed");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("synthetic-private");
  } finally {
    warn.mockRestore();
  }
});

function response(events: unknown[]) {
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`)
    .join(""), { headers: { "Content-Type": "text/event-stream" } });
}

it.each([false, true])("finishes ChatRun without false stop, mixed=%s", async mixed => {
  const tab = { id: 7, url: "https://example.test", title: "Fixture" };
  vi.stubGlobal("chrome", { tabs: {
    query: vi.fn().mockResolvedValue([tab]), get: vi.fn().mockResolvedValue(tab),
  } });
  mocks.read.mockReset().mockResolvedValue({ content: "Page content." });
  const api = {
    request: vi.fn(async () => response([
      { type: "start", messageId: "server-assistant" },
      ...(mixed && mocks.read.mock.calls.length ? [] : [
        tool(),
        { type: "tool-output-available", toolCallId: "remote-1",
          output: { secretServerValue: "Never send back." } },
      ]),
      ...(mixed && !mocks.read.mock.calls.length
        ? [{ ...tool("mie_read_page", "browser-1"), input: { tabId: 7 } }]
        : [{ type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta: "Finished answer." }]),
      { type: "finish", finishReason: mixed && !mocks.read.mock.calls.length
        ? "tool-calls" : "stop" },
    ])),
    json: vi.fn().mockResolvedValue({ state: "done" }),
  };
  const model = ChatModelSchema.parse({ id: "fixture", name: "Fixture",
    selectable: true, active: true, audienceHidden: false,
    capabilities: { tools: mixed }, inputModalities: ["text"], reasoningEffort: null,
    requiredMembershipTier: "free", effortMembershipTiers: {}, tools: mixed,
    vision: false, inputPrice: 1, outputPrice: 1, priceUnit: "credits" });
  const emit = vi.fn();
  const run = new ChatRun(api as unknown as MonkeysApi, emit, vi.fn());
  await run.send({ text: "Synthetic search.", model, shareTab: mixed,
    files: [], windowId: 1 });
  expect(api.json).not.toHaveBeenCalled();
  expect(api.request).toHaveBeenCalledTimes(mixed ? 2 : 1);
  expect(mocks.read).toHaveBeenCalledTimes(mixed ? 1 : 0);
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({
    type: "message", message: expect.objectContaining({ text: "Finished answer." }),
  }));
  if (mixed) {
    const calls = api.request.mock.calls as unknown as [string, RequestInit][];
    const body = JSON.parse(String(calls[1][1].body));
    expect(body.messages[0].parts).toEqual([expect.objectContaining({
      toolCallId: "browser-1", type: "tool-mie_read_page", state: "output-available",
    })]);
    expect(JSON.stringify(body)).not.toContain("Never send back");
    expect(JSON.stringify(body)).not.toContain("webSearch");
  }
});
