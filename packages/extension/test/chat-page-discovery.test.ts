import { beforeEach, expect, it, vi } from "vitest";
import type { MonkeysApi } from "../src/chat/api.js";
import { ChatModelSchema } from "../src/chat/protocol.js";
import type { WireMessage } from "../src/chat/stream-message.js";

const mocks = vi.hoisted(() => ({ read: vi.fn(), create: vi.fn() }));
vi.mock("../src/tools/index.js", () => ({ TOOL_HANDLERS: new Map([
  ["read_page", mocks.read], ["tabs_create", mocks.create],
]) }));
vi.mock("../src/tools/tabs.js", () => ({ isManagedTab: () => false }));
vi.mock("../src/tools/tab-activity.js", () => ({
  withToolActivity: (_name: unknown, _args: unknown, _timeout: unknown,
    execute: () => unknown) => execute(),
}));
vi.mock("../src/debugger.js", () => ({ debuggerManager: { send: vi.fn() } }));
import { ChatRun } from "../src/chat/run.js";

beforeEach(() => {
  vi.clearAllMocks();
  const tab = { id: 7, url: "https://example.test/task", title: "Task" };
  vi.stubGlobal("chrome", { tabs: {
    query: vi.fn().mockResolvedValue([tab]),
    get: vi.fn().mockResolvedValue(tab),
  } });
  mocks.read.mockResolvedValue({ content: "Existing task page." });
});

function stream(tools: { name: string; input: unknown }[] = [], index = 0) {
  const events: unknown[] = [
    { type: "start", messageId: `assistant-${index}` },
    { type: "data-run-control", data: {
      runId: "73c4324b-439c-4673-a141-d034c02b1684", mode: "local",
    } },
    ...tools.map((tool, position) => ({ type: "tool-input-available",
      toolCallId: `call-${index}-${position}`,
      toolName: tool.name, input: tool.input })),
    { type: "finish", finishReason: tools.length ? "tool-calls" : "stop" },
  ];
  return new Response(events.map(value => `data: ${JSON.stringify(value)}\n\n`)
    .join(""), { headers: { "Content-Type": "text/event-stream" } });
}

it("recovers a premature create by discovering and reading the existing path", async () => {
  const responses = [
    [{ name: "mie_tabs_create", input: { url: "https://example.test" } }],
    [{ name: "mie_tabs_context", input: {} },
      { name: "mie_tabs_create", input: { url: "https://example.test" } }],
    [{ name: "mie_read_page", input: { tabId: 7 } }],
  ];
  const bodies: { browserContext: Record<string, unknown>;
    messages: WireMessage[] }[] = [];
  const api = { request: vi.fn(async (_path: string, init: RequestInit) => {
    const index = bodies.length;
    bodies.push(JSON.parse(String(init.body)));
    return stream(responses[index], index);
  }) } as unknown as MonkeysApi;
  const model = ChatModelSchema.parse({ id: "fixture", name: "Fixture",
    selectable: true, active: true, audienceHidden: false,
    capabilities: { tools: true }, inputModalities: ["text"], reasoningEffort: null,
    requiredMembershipTier: "free", effortMembershipTiers: {}, tools: true,
    vision: false, inputPrice: 1, outputPrice: 1, priceUnit: "credits" });
  const emit = vi.fn();
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const run = new ChatRun(api, emit, vi.fn());
    await run.send({ text: "Test example.test using the current page.",
      model, shareTab: true, files: [], windowId: 1 });
    expect(bodies).toHaveLength(4);
    const firstResult = bodies[1].messages[0].parts[0];
    expect(firstResult).toMatchObject({ state: "output-error",
      toolCallId: "call-0-0", input: { url: "https://example.test" } });
    expect(firstResult.errorText).toContain("mie_tabs_context");
    expect(bodies[2].messages[0].parts[0].output).toEqual({ tabs: [
      { id: 7, url: "https://example.test/task", title: "Task" },
    ] });
    expect(bodies[2].messages[0].parts[1]).toMatchObject({ state: "output-error",
      toolCallId: "call-1-1" });
    expect(bodies[2].messages[0].parts[1].errorText).toContain("later model step");
    expect(bodies[3].messages[0].parts[0].output)
      .toEqual({ content: "Existing task page." });
    expect(mocks.read).toHaveBeenCalledOnce();
    expect(mocks.read.mock.calls[0][0]).toMatchObject({ tabId: 7 });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(emit.mock.calls.some(([event]) => event.type === "approval")).toBe(false);
    expect(Object.keys(bodies[0].browserContext).sort())
      .toEqual(["sessionId", "tools", "version"]);
  } finally {
    errors.mockRestore();
  }
});
