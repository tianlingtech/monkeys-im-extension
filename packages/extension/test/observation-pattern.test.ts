import { beforeEach, expect, it, vi } from "vitest";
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

function emit(method: string, params: object) {
  chromeMock.debugger.onEvent.emit({ tabId: 1 }, method, params);
}

it("filters level/text separately before limit, and clear empties nonmatches", async () => {
  await handlers.readConsoleMessages(ConsoleSchema.parse({ tabId: 1 }));
  for (const [type, text] of [["log", "warn1"], ["error", "warn2"],
    ["error", "WARN3"], ["log", "unchosen"]]) {
    emit("Runtime.consoleAPICalled", { type, args: [{ type: "string", value: text }] });
  }
  const read = (input: object) => handlers.readConsoleMessages(
    ConsoleSchema.parse({ tabId: 1, patternMode: "regex", ...input }),
  );
  const separate = JSON.parse((await read({ pattern: "error.*WARN3" })).content);
  expect(separate.entries).toEqual([]);
  const result = JSON.parse((await read({ pattern: "^warn[0-9]$", onlyErrors: true,
    limit: 1, clear: true })).content);
  expect(result.entries.map((entry: { text: string }) => entry.text)).toEqual(["WARN3"]);
  expect(result.omitted).toBe(1);
  expect(JSON.parse((await handlers.readConsoleMessages(
    ConsoleSchema.parse({ tabId: 1 }),
  )).content).entries).toEqual([]);
});

it("uses case-sensitive URL regex and returns the original source entries", async () => {
  await handlers.readNetworkRequests(NetworkSchema.parse({ tabId: 1 }));
  for (const [requestId, path] of [["a", "api/1"], ["b", "API/2"], ["c", "api/3"]]) {
    emit("Network.requestWillBeSent", {
      requestId, request: { url: `http://fixture/${path}`, method: "GET" },
    });
  }
  const result = JSON.parse((await handlers.readNetworkRequests(NetworkSchema.parse({
    tabId: 1, urlPattern: "/api/[13]$", patternMode: "regex", limit: 1,
  }))).content);
  expect(result.entries.map((entry: { requestId: string }) => entry.requestId))
    .toEqual(["c"]);
  expect(result.omitted).toBe(1);
});
