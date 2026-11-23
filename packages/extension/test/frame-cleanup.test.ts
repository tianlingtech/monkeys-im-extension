import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let releaseFrameNode: typeof import("../src/tools/frame-scope.js").releaseFrameNode;
let withFrameTarget: typeof import("../src/tools/frame-target.js").withFrameTarget;
const scope = { tabId: 1, frameId: "remote", contextId: 10,
  target: { targetId: "remote" }, owners: [], documents: [{
    target: { targetId: "remote" }, frameId: "remote", loaderId: "first",
  }] };

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Runtime.releaseObject") {
      throw new Error("Cannot find context with specified id");
    }
    if (method === "Page.getFrameTree") return { frameTree: { frame: {
      id: "remote", url: "http://fixture/remote", loaderId: "second",
    } } };
    return {};
  });
  ({ releaseFrameNode } = await import("../src/tools/frame-scope.js"));
  ({ withFrameTarget } = await import("../src/tools/frame-target.js"));
});

it("accepts an already-destroyed object after a verified document navigation", async () => {
  await expect(releaseFrameNode(scope, "old-object")).resolves.toBeUndefined();
  expect(mock.debugger.sendCommand).toHaveBeenCalledWith(
    scope.target, "Page.getFrameTree", {});
});

it("retains real release errors even after navigation", async () => {
  mock.debugger.sendCommand.mockRejectedValue(new Error("Permission denied."));
  await expect(releaseFrameNode(scope, "old-object", new Error("Action failed.")))
    .rejects.toThrow(/Action failed.*Permission denied/);
});

it("verifies that the old context is absent when the document still exists", async () => {
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Page.getFrameTree") return { frameTree: { frame: {
      id: "remote", loaderId: "first",
    } } };
    throw new Error("Cannot find context with specified id");
  });
  await expect(releaseFrameNode(scope, "old-object")).resolves.toBeUndefined();
  expect(mock.debugger.sendCommand).toHaveBeenCalledWith(
    scope.target, "Runtime.evaluate", {
      contextId: 10, expression: "0", returnByValue: true,
    });
});

it("does not hide a missing-object error if the original context still responds", async () => {
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Runtime.releaseObject") throw new Error("Cannot find object");
    if (method === "Page.getFrameTree") return { frameTree: { frame: {
      id: "remote", loaderId: "first",
    } } };
    return { result: { value: 0 } };
  });
  await expect(releaseFrameNode(scope, "old-object"))
    .rejects.toThrow(/cleanup failed.*Cannot find object/);
});

it("accepts detach failure only when the target is confirmed gone", async () => {
  mock.debugger.detach.mockRejectedValue(new Error("No target with given id"));
  await expect(withFrameTarget("remote", async () => "performed"))
    .resolves.toBe("performed");
  mock.debugger.getTargets.mockResolvedValue([{
    id: "remote", tabId: 1, attached: true, type: "iframe", title: "", url: "",
  }]);
  await expect(withFrameTarget("remote", async () => "performed"))
    .rejects.toThrow(/cleanup failed.*No target/);
});

it("preserves an action error when its target was already removed", async () => {
  mock.debugger.detach.mockRejectedValue(new Error("No target with given id"));
  await expect(withFrameTarget("remote", async () => {
    throw new Error("Action failed.");
  })).rejects.toThrow("Action failed.");
});

it("reports verification failures with the original cleanup error", async () => {
  mock.debugger.detach.mockRejectedValue(new Error("No target with given id"));
  mock.debugger.getTargets.mockRejectedValue(new Error("Targets unavailable."));
  await expect(withFrameTarget("remote", async () => "performed"))
    .rejects.toThrow(/verification failed.*No target.*Targets unavailable/);
});
