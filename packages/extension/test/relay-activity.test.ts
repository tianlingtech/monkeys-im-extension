import { beforeEach, expect, it, vi } from "vitest";

const touch = vi.hoisted(() => vi.fn());
const hidden = vi.hoisted(() => vi.fn(async (_tabId: number, action: () => Promise<unknown>) =>
  await action()));
vi.mock("../src/tools/tab-activity.js", () => ({ touchRelayActivity: touch }));
vi.mock("../src/tools/tabs.js", () => ({ isManagedTab: async () => true }));
vi.mock("../src/tools/visual-feedback.js", () => ({ withFeedbackHidden: hidden }));
beforeEach(() => { touch.mockReset(); hidden.mockClear(); });

it("ignores session setup commands", async () => {
  const { withRelayActivity } = await import("../src/relay-activity.js");
  for (const method of ["Page.enable", "Target.setAutoAttach",
    "Runtime.runIfWaitingForDebugger", "Page.addScriptToEvaluateOnNewDocument",
    "Browser.getVersion"]) {
    expect(await withRelayActivity({ tabId: 1 }, method, async () => "ok")).toBe("ok");
  }
  expect(touch).not.toHaveBeenCalled();
});

it("marks operating commands before and after they run", async () => {
  const { withRelayActivity } = await import("../src/relay-activity.js");
  const failed = withRelayActivity({ tabId: 2 }, "Input.dispatchMouseEvent",
    async () => { throw new Error("boom"); });
  await expect(failed).rejects.toThrow("boom");
  expect(touch.mock.calls).toEqual([[2, expect.any(Function)], [2, expect.any(Function)]]);
  expect(hidden).not.toHaveBeenCalled();
});

it("hides the overlay only for top-level relay screenshots", async () => {
  const { withRelayActivity } = await import("../src/relay-activity.js");
  await withRelayActivity({ tabId: 3 }, "Page.captureScreenshot", async () => ({}));
  await withRelayActivity({ tabId: 3, sessionId: "child" }, "Page.captureScreenshot",
    async () => ({}));
  expect(hidden).toHaveBeenCalledTimes(1);
  expect(hidden.mock.calls[0]?.[0]).toBe(3);
});
