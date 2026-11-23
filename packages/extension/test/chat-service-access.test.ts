import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MonkeysApi } from "../src/chat/api.js";
import { MonkeysAuth } from "../src/chat/auth.js";

const origin = "https://service.example.test";
const redirected = { type: "opaqueredirect", status: 0 } as Response;

describe("protected service browser authorization", () => {
  const request = vi.fn();
  const create = vi.fn(async () => ({ id: 1 }));
  const store = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", request);
    vi.stubGlobal("chrome", { tabs: { create }, storage: { local: { set: store } } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens only the configured service for normal authorization after a redirect", async () => {
    request
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(redirected);
    const auth = new MonkeysAuth(new MonkeysApi(origin));
    await expect(auth.login(new AbortController().signal, vi.fn())).rejects.toThrow(
      "请在新开的网页完成访问授权",
    );
    expect(create).toHaveBeenCalledWith({ url: origin, active: true });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]![1]).toMatchObject({
      method: "POST",
      credentials: "include",
      redirect: "error",
    });
    expect(request.mock.calls[1]![1]).toMatchObject({
      method: "GET",
      credentials: "include",
      redirect: "manual",
    });
    expect(new Headers(request.mock.calls[1]![1].headers).has("Authorization")).toBe(
      false,
    );
    expect(request.mock.calls[1]![1].body).toBeUndefined();
    expect(store).not.toHaveBeenCalled();
  });

  it("does not misclassify a network failure when the diagnostic request does not redirect", async () => {
    request
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response(null, { status: 405 }));
    const auth = new MonkeysAuth(new MonkeysApi(origin));
    await expect(auth.login(new AbortController().signal, vi.fn())).rejects.toThrow(
      "无法连接 Monkeys",
    );
    expect(create).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  });

  it("never retries chat POSTs or probes service access on a chat failure", async () => {
    const api = new MonkeysApi(origin);
    api.setToken("mkm_synthetic_test");
    request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(
      api.request("/api/chat", { method: "POST", body: "{}" }),
    ).rejects.toThrow("无法连接 Monkeys");
    expect(request).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps invalid Bearer failures explicit even when browser cookies are available", async () => {
    const api = new MonkeysApi(origin);
    api.setToken("mkm_synthetic_invalid");
    request.mockResolvedValueOnce(
      Response.json({ code: "unauthorized:auth" }, { status: 401 }),
    );
    await expect(api.request("/api/account/profile")).rejects.toMatchObject({
      status: 401,
    });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]![1]).toMatchObject({
      credentials: "include",
      redirect: "error",
    });
    expect(new Headers(request.mock.calls[0]![1].headers).get("Authorization")).toBe(
      "Bearer mkm_synthetic_invalid",
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("does not open an authorization page or run a probe after cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    request.mockRejectedValueOnce(new DOMException("Cancelled", "AbortError"));
    const auth = new MonkeysAuth(new MonkeysApi(origin));
    await expect(auth.login(controller.signal, vi.fn())).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
  });
});
