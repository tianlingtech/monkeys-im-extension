import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let platform: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules();
  mock = createChromeMock();
  platform = vi.fn(async () => ({ os: "mac" }));
  vi.stubGlobal("chrome", { ...mock,
    runtime: { ...mock.runtime, getPlatformInfo: platform } });
});

it("sends selectAll with mac Meta+a keydown only", async () => {
  const { computer } = await import("../src/tools/computer.js");
  await computer({ tabId: 1, action: "key", key: "a", modifiers: ["Meta"] });
  const events = mock.debugger.sendCommand.mock.calls
    .filter(([, method]) => method === "Input.dispatchKeyEvent").map(([, , args]) => args);
  expect(events).toHaveLength(2);
  expect(events[0]).toMatchObject({ type: "keyDown", key: "a", modifiers: 4,
    commands: ["selectAll"] });
  expect(events[0]).not.toHaveProperty("text");
  expect(events[1]).toMatchObject({ type: "keyUp" });
  expect(events[1]).not.toHaveProperty("commands");
});

it("preserves non-mac and unrelated shortcut semantics", async () => {
  const { keyEditingCommands } = await import("../src/tools/key-editing-commands.js");
  for (const modifiers of [undefined, ["Control"], ["Meta", "Shift"], ["Alt"]]) {
    expect(await keyEditingCommands("a", modifiers)).toEqual([]);
  }
  expect(await keyEditingCommands("b", ["Meta"])).toEqual([]);
  expect(platform).not.toHaveBeenCalled();
  platform.mockResolvedValue({ os: "win" });
  expect(await keyEditingCommands("a", ["Meta"])).toEqual([]);
  platform.mockResolvedValue({ os: "mac" });
  expect(await keyEditingCommands("A", ["Meta"])).toEqual(["selectAll"]);
});

it("fails explicitly before keyboard input if platform lookup fails", async () => {
  platform.mockRejectedValue(new Error("Platform unavailable."));
  const { computer } = await import("../src/tools/computer.js");
  await expect(computer({ tabId: 1, action: "key", key: "a", modifiers: ["Meta"] }))
    .rejects.toThrow("Platform unavailable.");
  expect(mock.debugger.sendCommand.mock.calls.some(([, method]) =>
    method === "Input.dispatchKeyEvent")).toBe(false);
});
