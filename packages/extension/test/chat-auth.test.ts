import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MonkeysApi } from "../src/chat/api.js";
import { MonkeysAuth, verificationUrl } from "../src/chat/auth.js";

const device = {
  device_code: "synthetic-device-code",
  user_code: "BCDF-GHJK",
  verification_uri: "https://monkeys.im/account/cli-auth",
  verification_uri_complete: "https://monkeys.im/account/cli-auth?code=BCDF-GHJK",
  interval: 5,
  expires_in: 600,
};

describe("Monkeys authentication boundary", () => {
  const get = vi.fn();
  const set = vi.fn();
  const remove = vi.fn();
  const access = vi.fn();
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("chrome", {
      storage: { local: { get, set, remove, setAccessLevel: access } },
      tabs: {
        create: vi.fn(async () => ({ id: 91 })),
        get: vi.fn(async () => ({ url: device.verification_uri })),
        remove: vi.fn(),
      },
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});
    get.mockResolvedValue({});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("only accepts verification on the configured Monkeys origin", () => {
    expect(verificationUrl(device)).toBe(device.verification_uri_complete);
    expect(() =>
      verificationUrl({
        ...device,
        verification_uri_complete: "https://evil.test/account/cli-auth",
      }),
    ).toThrow();
    expect(() =>
      verificationUrl({
        ...device,
        verification_uri_complete: "https://monkeys.im/api/other",
      }),
    ).toThrow();
  });

  it.each([undefined, null, "", "invalid", "en-US", "en", "zh-CN", "ja"])(
    "projects only a supported account locale: %j",
    async (locale) => {
      fetchMock.mockResolvedValueOnce(Response.json({ name: "Synthetic", locale }));
      const api = new MonkeysApi();
      api.setToken("mkm_synthetic_locale");
      const profile = await new MonkeysAuth(api).profile();
      expect(profile.locale).toBe(
        ["en", "zh-CN", "ja"].includes(locale as string) ? locale : "en",
      );
      expect(Object.keys(profile).sort()).toEqual(["locale", "name"]);
    },
  );

  it("protects profile-local credential storage from content scripts", async () => {
    const auth = new MonkeysAuth(new MonkeysApi());
    expect(await auth.load()).toBe(false);
    expect(access).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
  });

  it("keeps opaque MIE tokens private and projects only the user display name", async () => {
    const token = "mkm_synthetic_opaque_token";
    const key = "mie.monkeys.auth.v1:https://monkeys.im";
    get.mockResolvedValue({ [key]: { token } });
    fetchMock.mockResolvedValue(
      Response.json({
        name: "Synthetic",
        username: "synthetic",
        email: "synthetic@example.test",
        id: "private-user-id",
      }),
    );
    const api = new MonkeysApi();
    const auth = new MonkeysAuth(api);
    await auth.load();
    expect(await auth.profile()).toEqual({ name: "Synthetic", locale: "en" });
    const request = fetchMock.mock.calls[0]!;
    expect(new Headers(request[1].headers).get("Authorization")).toBe(
      `Bearer ${token}`,
    );
    expect(request[1]).toMatchObject({ credentials: "include", redirect: "error" });
  });

  it("does not send credentials to a different origin", async () => {
    const api = new MonkeysApi();
    api.setToken("mkm_synthetic_secret");
    await expect(api.request("https://evil.test/api/models")).rejects.toThrow(
      "Invalid",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("isolates persisted credentials and verification links by configured origin", async () => {
    const customOrigin = "https://service.example.test";
    const prodKey = "mie.monkeys.auth.v1:https://monkeys.im";
    const customKey = `mie.monkeys.auth.v1:${customOrigin}`;
    get.mockImplementation(async (key: string) =>
      key === customKey ? {} : { [prodKey]: { token: "mkm_production_canary" } },
    );
    const customApi = new MonkeysApi(customOrigin);
    const auth = new MonkeysAuth(customApi);
    expect(await auth.load()).toBe(false);
    expect(get).toHaveBeenCalledWith(customKey);
    await expect(customApi.request("/api/models")).rejects.toThrow("请先登录");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(() => verificationUrl(device, customOrigin)).toThrow("无效的授权地址");
    const customDevice = {
      ...device,
      verification_uri: `${customOrigin}/account/cli-auth`,
      verification_uri_complete: `${customOrigin}/account/cli-auth?code=BCDF-GHJK`,
    };
    expect(verificationUrl(customDevice, customOrigin)).toBe(
      customDevice.verification_uri_complete,
    );
  });

  it("pins requests and the selected credential to their API instance", async () => {
    const customOrigin = "https://service.example.test";
    const api = new MonkeysApi(customOrigin);
    api.setToken("mkm_custom_canary");
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await api.request("/api/models");
    expect(fetchMock.mock.calls[0]![0]).toBe(`${customOrigin}/api/models`);
    expect(new Headers(fetchMock.mock.calls[0]![1].headers).get("Authorization")).toBe(
      "Bearer mkm_custom_canary",
    );
    await expect(api.request("https://monkeys.im/api/models")).rejects.toThrow(
      "Invalid",
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    await new MonkeysAuth(api).clear();
    expect(remove).toHaveBeenCalledWith(`mie.monkeys.auth.v1:${customOrigin}`);
  });

  it("explains an unsupported login service without opening an approval tab", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "invalid_client" }, { status: 400 }),
    );
    const auth = new MonkeysAuth(new MonkeysApi());
    await expect(auth.login(new AbortController().signal, vi.fn())).rejects.toThrow(
      "当前服务尚未支持 MIE 登录",
    );
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it("clears local credentials even when server revocation fails", async () => {
    get.mockResolvedValue({
      "mie.monkeys.auth.v1:https://monkeys.im": {
        token: "mkm_synthetic_token",
      },
    });
    fetchMock.mockResolvedValue(
      Response.json({ error: "unavailable" }, { status: 503 }),
    );
    const api = new MonkeysApi();
    const auth = new MonkeysAuth(api);
    await auth.load();
    await expect(auth.logout()).rejects.toThrow();
    expect(remove).toHaveBeenCalledWith("mie.monkeys.auth.v1:https://monkeys.im");
    await expect(api.request("/api/models")).rejects.toThrow("请先登录");
  });

  it("exchanges the MIE device grant with an opaque access token", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(Response.json(device)).mockResolvedValueOnce(
      Response.json({
        access_token: "mkm_new_synthetic_token",
        token_type: "Bearer",
        scope: "mie",
      }),
    );
    const api = new MonkeysApi();
    const auth = new MonkeysAuth(api);
    const login = auth.login(new AbortController().signal, vi.fn());
    await vi.advanceTimersByTimeAsync(5000);
    await login;
    expect(set).toHaveBeenCalledWith({
      "mie.monkeys.auth.v1:https://monkeys.im": {
        token: "mkm_new_synthetic_token",
      },
    });
    expect(fetchMock.mock.calls[1]![1].body.get("client_id")).toBe("monkeys-mie");
  });
});
