import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/chat/options-server.js", () => ({ initializeServerOptions: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("completes slow polls and ignores a stale failure after saving", async () => {
  vi.useFakeTimers();
  const field = () => ({ value: "", defaultValue: "", textContent: "" });
  const name = field();
  const status = field();
  const error = field();
  const form = { addEventListener: vi.fn() };
  const fields = new Map<string, unknown>([
    ["#name", name], ["#note", field()], ["#status", status], ["#error", error],
    ["form", form], ["#version", field()], ["button", {}],
  ]);
  vi.stubGlobal("document", { querySelector: (key: string) => fields.get(key) });
  const slow = Promise.withResolvers<unknown>();
  const stale = Promise.withResolvers<unknown>();
  const profile = { id: crypto.randomUUID(), name: "profile-12345678" };
  const sendMessage = vi.fn()
    .mockReturnValueOnce(slow.promise)
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce({ profile: { ...profile, name: "work" }, status: "online" });
  vi.stubGlobal("chrome", { runtime: { getManifest: () => ({ version: "1.0.0" }),
    sendMessage } });
  await import("../src/options.js");
  await vi.advanceTimersByTimeAsync(3200);
  expect(sendMessage).toHaveBeenCalledOnce();
  slow.resolve({ profile, status: "online" });
  await vi.advanceTimersByTimeAsync(0);
  expect(name.value).toBe(profile.name);
  await vi.advanceTimersByTimeAsync(1500);
  name.value = "work";
  form.addEventListener.mock.calls[0]![1]({ preventDefault: vi.fn() });
  await vi.advanceTimersByTimeAsync(0);
  stale.reject(new Error("Old request disconnected."));
  await vi.advanceTimersByTimeAsync(0);
  expect(name.value).toBe("work");
  expect(status.textContent).toBe("Connected");
  expect(error.textContent).toBe("");
});
