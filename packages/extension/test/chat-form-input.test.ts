import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MonkeysApi } from "../src/chat/api.js";
import { ChatModelSchema } from "../src/chat/protocol.js";

const mocks = vi.hoisted(() => ({
  send: vi.fn(), command: vi.fn(), nodes: new Map<number, object>(),
}));
vi.mock("../src/debugger.js", () => ({ debuggerManager: mocks }));
vi.mock("../src/tools/visual-feedback.js", () => ({ showActivity: vi.fn() }));
vi.mock("../src/tools/frame-scope.js", () => ({
  assertFrameNode: vi.fn(),
  withFrameScope: async (tabId: number, frameId: string, work: Function) =>
    work({ target: { tabId, sessionId: frameId }, frameId }),
}));
vi.mock("../src/tools/frame-references.js", () => ({
  withFrameReference: async (_scope: unknown, ref: number, work: Function) =>
    work(`node-${ref}`, ref),
}));
vi.mock("../src/tools/index.js", async () => {
  const { formInput } = await import("../src/tools/form-input.js");
  return { TOOL_HANDLERS: new Map([["form_input", formInput]]) };
});
vi.mock("../src/tools/tabs.js", () => ({ isManagedTab: () => false }));
vi.mock("../src/tools/tab-activity.js", () => ({
  withToolActivity: (_name: unknown, _args: unknown, _timeout: unknown,
    execute: () => unknown) => execute(),
}));
import { BrowserScope } from "../src/chat/browser-tools.js";
import { ChatRun } from "../src/chat/run.js";

const CANARY = "opaque-canary-731";
class SyntheticInput {
  tagName = "INPUT";
  isConnected = true;
  ownerDocument = document;
  labels: { textContent: string }[] = [];
  controlled = false;
  reads = 0;
  writes = 0;
  private stored = CANARY;
  constructor(readonly type = "text", readonly attrs: Record<string, string> = {}) {}
  get id() { return this.attrs.id ?? ""; }
  get value() { this.reads += 1; return this.stored; }
  set value(value: string) { this.writes += 1; this.stored = value; }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  contains(node: unknown) { return node === this; }
  matches(selector: string) {
    return ["password", "hidden"].includes(this.type)
      && selector.includes(`type="${this.type}"`);
  }
  dispatchEvent() { if (this.controlled) this.stored = CANARY; return true; }
}

beforeEach(() => {
  vi.clearAllMocks();mocks.nodes.clear();
  vi.stubGlobal("document", { getElementById: () => null });
  vi.stubGlobal("HTMLInputElement", SyntheticInput);
  vi.stubGlobal("HTMLTextAreaElement", class {});
  vi.stubGlobal("chrome", { tabs: {
    query: vi.fn(async () => [{ id: 7, url: "https://fixture.test/" }]),
    get: vi.fn(async () => ({ id: 7, url: "https://fixture.test/" })),
  } });
  const execute = async (_target: unknown, method: string,
    params: Record<string, unknown>) => {
    if (method === "DOM.resolveNode") return {
      object: { objectId: `node-${params.backendNodeId}` },
    };
    if (method !== "Runtime.callFunctionOn") return {};
    const node = mocks.nodes.get(Number(String(params.objectId).slice(5)));
    const args = (params.arguments as { value: unknown }[] ?? []).map(a => a.value);
    try {
      const fn = Function(`return (${params.functionDeclaration})`)();
      return { result: { value: fn.apply(node, args) } };
    } catch {
      return { exceptionDetails: { text: "Uncaught",
        exception: { description: `Error: ${CANARY}` } } };
    }
  };
  mocks.send.mockImplementation(execute);mocks.command.mockImplementation(execute);
});
afterEach(() => vi.unstubAllGlobals());

async function runForm(frameId?: string, value: string | boolean | number = "x") {
  const scope = new BrowserScope();await scope.shareCurrent(1);
  return scope.execute("mie_form_input", { tabId: 7, backendNodeId: 9,
    value, ...(frameId ? { frameId } : {}) }, new AbortController().signal, false, async () => {});
}

function stream(events: object[]) {
  return new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join("")
    + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
}

const fields: [string, Record<string, string>][] = [
  ["password", {}], ["hidden", {}], ["text", { name: "api_key" }],
  ["text", { autocomplete: "one-time-code" }],
  ["text", { "aria-label": "Access token" }],
  ["number", { name: "accessToken", "aria-label": "Context window (tokens)" }],
  ["text", { name: "tokenName", autocomplete: "one-time-code" }],
  ["text", { name: "tokenName", "aria-label": "Token name and secret" }],
  ["text", { "aria-label": "Context window (tokens)" }],
  ["password", { "aria-label": "Token name" }],
  ["number", { "aria-label": "security", placeholder: "code" }],
];

describe.each([undefined, "frame-1"])("chat form privacy in %s", frameId => {
  it.each(fields)("rejects sensitive %s %j before mutation", async (type, attrs) => {
    const node = new SyntheticInput(type, attrs);node.controlled = true;
    mocks.nodes.set(9, node);
    await expect(runForm(frameId)).rejects.toThrow(/sensitive/i);
    expect(node.writes).toBe(0);expect(node.reads).toBe(0);
  });

  it("never returns the old value of an ordinary controlled field", async () => {
    const node = new SyntheticInput();node.controlled = true;mocks.nodes.set(9, node);
    const output = await runForm(frameId);
    expect(JSON.stringify(output)).not.toContain(CANARY);
    expect(JSON.stringify(output)).toContain("matched=false");
  });

  it("keeps ordinary writes usable without echoing page values", async () => {
    const node = new SyntheticInput();mocks.nodes.set(9, node);
    const output = await runForm(frameId);
    expect(JSON.stringify(output)).toContain("matched=true");
    expect(node.value).toBe("x");expect(JSON.stringify(output)).not.toContain(CANARY);
  });

  it.each([
    ["number", { name: "contextWindow", "aria-label": "Context window (tokens)" },
      128000],
    ["number", { name: "maxTokens", "aria-label": "上下文窗口(token)" }, 8192],
    ["text", { name: "tokenName", "aria-label": "TOKEN NAME" }, "My integration"],
  ] as const)("writes public %s metadata without echoing values", async (
    type, attrs, value,
  ) => {
    const node = new SyntheticInput(type, attrs);
    mocks.nodes.set(9, node);
    const output = await runForm(frameId, value);
    expect(output).toMatchObject({ content: expect.stringContaining("matched=true") });
    expect(node.value).toBe(String(value));
    expect(JSON.stringify(output)).not.toContain(CANARY);
    expect(JSON.stringify(output)).not.toContain(String(value));
  });

  it.each([
    ["apiKeyId", "Use a saved key", true],
    ["apiKeyId", "API key", false],
    ["apiKey", "Use a saved key", false],
  ] as const)("keeps saved-key ID selection bounded: %s / %s", async (
    name, label, allowed,
  ) => {
    const node = Object.assign(new SyntheticInput("text", { name }), {
      tagName: "SELECT", options: [{ value: "public-id", textContent: "Choice" }],
      labels: [{ textContent: label, contains: () => false }],
    });
    mocks.nodes.set(9, node);
    if (!allowed) {
      await expect(runForm(frameId, "Choice")).rejects.toThrow(/sensitive/i);
      expect(node.writes).toBe(0);
      return;
    }
    const output = await runForm(frameId, "Choice");
    expect(node.value).toBe("public-id");
    expect(JSON.stringify(output)).not.toMatch(/public-id|Choice|opaque-canary/);
  });

  it("rejects fields identified by associated labels before mutation", async () => {
    const node = new SyntheticInput();node.labels = [{ textContent: "API key" }];
    mocks.nodes.set(9,node);await expect(runForm(frameId)).rejects.toThrow(/sensitive/i);
    expect(node.reads).toBe(0);expect(node.writes).toBe(0);
  });

  it("does not echo option values or available options", async () => {
    const node = new SyntheticInput() as SyntheticInput & {
      options: { value: string; textContent: string }[];
    };
    node.tagName = "SELECT";node.options = [{ value: CANARY, textContent: "Choice" }];
    mocks.nodes.set(9,node);
    await expect(runForm(frameId)).rejects.toThrow("No option matched");
    const output = await runForm(frameId,"Choice");
    expect(JSON.stringify(output)).not.toContain(CANARY);
    expect(JSON.stringify(output)).toContain("matched=true");
  });

  it("does not expose unknown error strings from a malformed response", async () => {
    mocks.nodes.set(9,new SyntheticInput());
    mocks.command.mockResolvedValue({ result: { value: { error: CANARY } } });
    await expect(runForm(frameId)).rejects.toThrow("Invalid form input result");
  });

  it("does not expose page exception details", async () => {
    const node = new SyntheticInput();
    node.getAttribute = () => { throw new Error(CANARY); };mocks.nodes.set(9, node);
    await runForm(frameId).then(() => { throw new Error("Unexpected form success."); },
      error => {
        expect(String(error)).not.toContain(CANARY);
        expect(String(error)).toContain("Form value evaluation failed");
      });
  });

  it.each(["password", "text"])("keeps %s canaries out of continuation bodies", async type => {
    const node = new SyntheticInput(type);node.controlled = true;mocks.nodes.set(9,node);
    const bodies: string[] = [];
    const api = { request: vi.fn(async (_path: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("x-monkeys-mie-approval-description"))
        .toBe("1");
      bodies.push(String(init.body));
      return stream(bodies.length === 1 ? [
        { type: "start", messageId: "assistant-1" },
        { type: "data-run-control", data: {
          runId: "73c4324b-439c-4673-a141-d034c02b1684", mode: "local" } },
        { type: "tool-input-available", toolCallId: "form-1", toolName: "mie_form_input",
          input: { tabId: 7, backendNodeId: 9, value: "x",
            approvalDescription: "  Fill the sample field.  ",
            ...(frameId ? { frameId } : {}) } },
        { type: "finish", finishReason: "tool-calls" },
      ] : [{ type: "start", messageId: "assistant-2" },
        { type: "finish", finishReason: "stop" }]);
    }) } as unknown as MonkeysApi;
    const model = ChatModelSchema.parse({ id: "fixture", name: "Fixture",
      selectable: true, active: true, audienceHidden: false,
      capabilities: { tools: true }, inputModalities: ["text"], reasoningEffort: null,
      requiredMembershipTier: "free", effortMembershipTiers: {}, tools: true,
      vision: false, inputPrice: 1, outputPrice: 1, priceUnit: "credits" });
    const errors = vi.spyOn(console,"error").mockImplementation(() => {});
    try {
      const decisions = vi.fn();
      const run = new ChatRun(api, (event) => {
        if (event.type === "approval") {
          decisions(event.id);
          run.approval.respond(event.id, true);
        }
      }, vi.fn());
      await run.send({ text: "Synthetic form task",
        model, shareTab: true, files: [], windowId: 1 });
      expect(decisions).toHaveBeenCalledOnce();
      expect(bodies).toHaveLength(2);expect(bodies.join("")).not.toContain(CANARY);
      expect(JSON.parse(bodies[1]).messages[0].parts[0].input.approvalDescription)
        .toBe("  Fill the sample field.  ");
      expect(JSON.stringify(errors.mock.calls)).not.toContain(CANARY);
    } finally { errors.mockRestore(); }
  });
});
