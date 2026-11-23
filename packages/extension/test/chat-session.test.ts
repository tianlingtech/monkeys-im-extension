import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "../src/chat/protocol.js";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  profile: vi.fn(),
  login: vi.fn(),
  clear: vi.fn(),
  logout: vi.fn(),
  catalog: vi.fn(),
  resource: vi.fn(),
  runs: [] as {
    send: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    cancelled: boolean;
    approval: { respond: ReturnType<typeof vi.fn> };
    finish?: () => void;
  }[],
}));
vi.mock("../src/chat/auth.js", () => ({
  MonkeysAuth: class {
    load = mocks.load;
    profile = mocks.profile;
    login = mocks.login;
    clear = mocks.clear;
    logout = mocks.logout;
  },
}));
vi.mock("../src/chat/catalog.js", () => ({ loadCatalog: mocks.catalog }));
vi.mock("../src/chat/upload.js", () => ({ uploadFile: vi.fn() }));
vi.mock("../src/chat/resources.js", () => ({ requestResource: mocks.resource }));
vi.mock("../src/chat/monkeys/lib/membership/model-gating.js", () => ({
  gateByMembershipTier: () => ({ ok: true }),
}));
vi.mock("../src/chat/run.js", () => ({
  ChatRun: class {
    cancelled = false;
    approval = { respond: vi.fn() };
    finish: (() => void) | undefined;
    send = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        this.finish = resolve;
      });
    });
    stop = vi.fn(async () => {
      this.cancelled = true;
      this.finish?.();
    });
    constructor() {
      mocks.runs.push(this);
    }
  },
}));
import { ChatSession } from "../src/chat/session.js";
import { MonkeysApiError } from "../src/chat/api.js";
import { localeKey } from "../src/chat/locales.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const catalog = {
  models: [
    {
      id: "model",
      name: "Model",
      provider: "provider",
      tools: true,
      vision: true,
      efforts: [],
      inputPrice: 1,
      outputPrice: 2,
      priceUnit: "credits",
      selectable: true,
      active: true,
      audienceHidden: false,
      capabilities: { tools: true },
      inputModalities: ["text", "image"],
      reasoningEffort: null,
      requiredMembershipTier: "free",
      effortMembershipTiers: {},
    },
  ],
  defaultModelId: "model",
  viewerMembershipTier: "free",
  priceFactor: 1.2,
};

describe("chat account lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.runs.length = 0;
    mocks.load.mockResolvedValue(true);
    mocks.profile.mockResolvedValue({ name: "Synthetic User", locale: "en" });
    const localeValues: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: localeValues[key] })),
          set: vi.fn(async (next: Record<string, unknown>) => {
            Object.assign(localeValues, next);
          }),
          remove: vi.fn(async (key: string) => {
            delete localeValues[key];
          }),
        },
      },
    });
    mocks.catalog.mockResolvedValue(catalog);
    mocks.clear.mockResolvedValue(undefined);
    mocks.logout.mockResolvedValue(undefined);
    mocks.login.mockResolvedValue(undefined);
    mocks.resource.mockResolvedValue({});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("accepts decisions only while running, never during sign-out", async () => {
    const session = new ChatSession(vi.fn());
    await session.command({ type: "initialize", windowId: 1 });
    const run = mocks.runs.at(-1)!;
    const decision = { type: "approve_action" as const,
      id: crypto.randomUUID(), allowed: true };
    await session.command(decision);
    expect(run.approval.respond).not.toHaveBeenCalled();
    const sending = session.command({ type: "send", text: "fixture",
      modelId: "model", shareTab: true });
    await vi.waitFor(() => expect(run.send).toHaveBeenCalled());
    await session.command(decision);
    expect(run.approval.respond).toHaveBeenCalledOnce();
    const clearing = deferred<void>();
    run.stop.mockImplementationOnce(async () => {
      await clearing.promise;
      run.cancelled = true;
      run.finish?.();
    });
    const logout = session.command({ type: "logout" });
    await vi.waitFor(() => expect(run.stop).toHaveBeenCalled());
    await session.command(decision);
    expect(run.approval.respond).toHaveBeenCalledOnce();
    clearing.resolve();
    await logout;
    await sending;
  });

  it("does not let a slow expired-session cleanup remove a newer account's language", async () => {
    const session = new ChatSession(vi.fn());
    await session.command({ type: "initialize", windowId: 1 });
    const clear = deferred<void>();
    mocks.clear.mockReturnValueOnce(clear.promise);
    mocks.resource.mockRejectedValueOnce(
      new MonkeysApiError(401, "expired", "Expired."),
    );
    const failed = session.command({
      type: "resource",
      requestId: crypto.randomUUID(),
      resource: "balance",
      method: "GET",
    });
    await vi.waitFor(() => expect(mocks.clear).toHaveBeenCalled());
    mocks.profile.mockResolvedValueOnce({ name: "New User", locale: "ja" });
    await session.command({ type: "login" });
    clear.resolve();
    await failed;
    const key = localeKey("https://monkeys.im");
    expect((await chrome.storage.session.get(key))[key]).toBe("ja");
  });

  it.each(["cancel", "dispose"])(
    "clears a language write that finishes after %s",
    async (action) => {
      mocks.load.mockResolvedValue(false);
      mocks.profile.mockResolvedValueOnce({ name: "Synthetic", locale: "ja" });
      const session = new ChatSession(vi.fn());
      await session.command({ type: "initialize", windowId: 1 });
      const save = vi.mocked(chrome.storage.session.set);
      const original = save.getMockImplementation()!;
      const gate = deferred<void>();
      save.mockImplementationOnce(async (values) => {
        await gate.promise;
        return original(values);
      });
      const login = session.command({ type: "login" });
      await vi.waitFor(() => expect(save).toHaveBeenCalled());
      const stopped =
        action === "cancel"
          ? session.command({ type: "cancel_login" })
          : session.dispose();
      gate.resolve();
      await Promise.all([login, stopped]);
      const key = localeKey("https://monkeys.im");
      expect((await chrome.storage.session.get(key))[key]).toBeUndefined();
    },
  );

  it("does not resume a waiting login after the service session is disposed", async () => {
    mocks.load.mockResolvedValue(false);
    let completeLogin!: () => void;
    mocks.login.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        completeLogin = resolve;
      }),
    );
    const session = new ChatSession(vi.fn());
    await session.command({ type: "initialize", windowId: 1 });
    const firstLogin = session.command({ type: "login" });
    await vi.waitFor(() => expect(mocks.login).toHaveBeenCalledOnce());
    const cleanup = deferred<void>();
    mocks.clear.mockReturnValueOnce(cleanup.promise);
    const cancel = session.command({ type: "cancel_login" });
    await vi.waitFor(() => expect(mocks.clear).toHaveBeenCalledOnce());
    const secondLogin = session.command({ type: "login" });
    await Promise.resolve();
    const dispose = session.dispose();
    cleanup.resolve();
    completeLogin();
    await Promise.all([firstLogin, cancel, secondLogin, dispose]);
    expect(mocks.login).toHaveBeenCalledOnce();
  });

  it("does not clear the next session's credentials after a disposed init returns 401", async () => {
    let rejectProfile!: (reason: Error) => void;
    mocks.profile.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectProfile = reject;
      }),
    );
    const origin = "https://a.example.test";
    const oldSession = new ChatSession(vi.fn(), origin);
    const oldInit = oldSession.command({ type: "initialize", windowId: 1 });
    await vi.waitFor(() => expect(mocks.profile).toHaveBeenCalledOnce());
    await oldSession.dispose();
    const newSession = new ChatSession(vi.fn(), origin);
    await newSession.command({ type: "initialize", windowId: 1 });
    const clears = mocks.clear.mock.calls.length;
    rejectProfile(new MonkeysApiError(401, "expired", "Old initialization expired."));
    await oldInit;
    expect(mocks.clear).toHaveBeenCalledTimes(clears);
  });

  it("blocks sends for the entire revocation window", async () => {
    const events: ChatEvent[] = [];
    const session = new ChatSession((event) => events.push(event));
    await session.command({ type: "initialize", windowId: 1 });
    const revoke = deferred<void>();
    mocks.logout.mockReturnValue(revoke.promise);
    const logout = session.command({ type: "logout" });
    await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalled());
    await session.command({
      type: "send",
      text: "must not send",
      modelId: "model",
      shareTab: true,
    });
    expect(mocks.runs[0]!.send).not.toHaveBeenCalled();
    revoke.resolve();
    await logout;
    expect(events.filter((event) => event.type === "state").at(-1)).toMatchObject({
      state: { phase: "signed_out" },
    });
  });

  it("does not let an old run finally restore ready during logout", async () => {
    const events: ChatEvent[] = [];
    const session = new ChatSession((event) => events.push(event));
    await session.command({ type: "initialize", windowId: 1 });
    const send = session.command({
      type: "send",
      text: "run",
      modelId: "model",
      shareTab: true,
    });
    await vi.waitFor(() => expect(mocks.runs[0]!.send).toHaveBeenCalled());
    const revoke = deferred<void>();
    mocks.logout.mockReturnValue(revoke.promise);
    const start = events.length;
    const logout = session.command({ type: "logout" });
    await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalled());
    await send;
    expect(
      events.slice(start).filter((event) => event.type === "state"),
    ).not.toContainEqual(
      expect.objectContaining({ state: expect.objectContaining({ phase: "ready" }) }),
    );
    revoke.resolve();
    await logout;
  });

  it("ignores a canceled login account response", async () => {
    mocks.load.mockResolvedValue(false);
    const events: ChatEvent[] = [];
    const session = new ChatSession((event) => events.push(event));
    await session.command({ type: "initialize", windowId: 1 });
    const profile = deferred<{ name: string }>();
    mocks.profile.mockReturnValue(profile.promise);
    const login = session.command({ type: "login" });
    await vi.waitFor(() => expect(mocks.profile).toHaveBeenCalled());
    await session.command({ type: "cancel_login" });
    profile.resolve({ name: "Late User" });
    await login;
    const last = events.filter((event) => event.type === "state").at(-1);
    expect(last).toMatchObject({ state: { phase: "signed_out" } });
    if (last?.type === "state") expect(last.state.user).toBeUndefined();
  });

  it("does not publish stale default-model catalog after logout", async () => {
    const events: ChatEvent[] = [];
    const session = new ChatSession((event) => events.push(event));
    await session.command({ type: "initialize", windowId: 1 });
    const pending = deferred<typeof catalog>();
    mocks.catalog.mockReturnValueOnce(pending.promise);
    const update = session.command({
      type: "resource",
      requestId: crypto.randomUUID(),
      resource: "defaults",
      method: "PUT",
      body: { kind: "chat", modelId: "model" },
    });
    await vi.waitFor(() => expect(mocks.catalog).toHaveBeenCalledTimes(2));
    await session.command({ type: "logout" });
    pending.resolve(catalog);
    await update;
    const last = events.filter((event) => event.type === "state").at(-1);
    expect(last).toMatchObject({ state: { phase: "signed_out", models: [] } });
  });

  it("does not let an old resource 401 clear a newer login", async () => {
    const session = new ChatSession(vi.fn());
    await session.command({ type: "initialize", windowId: 1 });
    let reject!: (reason: Error) => void;
    mocks.resource.mockReturnValueOnce(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    const request = session.command({
      type: "resource",
      requestId: crypto.randomUUID(),
      resource: "balance",
      method: "GET",
    });
    await vi.waitFor(() => expect(mocks.resource).toHaveBeenCalled());
    await session.command({ type: "logout" });
    await session.command({ type: "login" });
    const clears = mocks.clear.mock.calls.length;
    reject(new MonkeysApiError(401, "unauthorized", "Old token expired."));
    await request;
    expect(mocks.clear).toHaveBeenCalledTimes(clears);
  });

  it("ignores the second old 401 after expiry and direct re-login", async () => {
    const events: ChatEvent[] = [];
    const session = new ChatSession((event) => events.push(event));
    await session.command({ type: "initialize", windowId: 1 });
    let first!: (reason: Error) => void;
    let second!: (reason: Error) => void;
    mocks.resource
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          first = reject;
        }),
      )
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          second = reject;
        }),
      );
    const one = session.command({
      type: "resource",
      requestId: crypto.randomUUID(),
      resource: "balance",
      method: "GET",
    });
    const two = session.command({
      type: "resource",
      requestId: crypto.randomUUID(),
      resource: "membership",
      method: "GET",
    });
    await vi.waitFor(() => expect(mocks.resource).toHaveBeenCalledTimes(2));
    first(new MonkeysApiError(401, "expired", "First expired request."));
    await one;
    await session.command({ type: "login" });
    const clears = mocks.clear.mock.calls.length;
    second(new MonkeysApiError(401, "expired", "Second expired request."));
    await two;
    expect(mocks.clear).toHaveBeenCalledTimes(clears);
    expect(events.filter((event) => event.type === "state").at(-1)).toMatchObject({
      state: { phase: "ready", user: { name: "Synthetic User" } },
    });
  });

  it("ignores a delayed stop 401 after account expiry and re-login", async () => {
    const events: ChatEvent[] = [];
    const session = new ChatSession((event) => events.push(event));
    await session.command({ type: "initialize", windowId: 1 });
    const running = session.command({
      type: "send",
      text: "run",
      modelId: "model",
      shareTab: true,
    });
    const oldRun = mocks.runs[0]!;
    await vi.waitFor(() => expect(oldRun.send).toHaveBeenCalled());
    let rejectStop!: (reason: Error) => void;
    oldRun.stop.mockImplementationOnce(async () => {
      oldRun.cancelled = true;
      oldRun.finish?.();
      await new Promise((_resolve, reject) => {
        rejectStop = reject;
      });
    });
    const stop = session.command({ type: "stop" });
    await vi.waitFor(() => expect(oldRun.stop).toHaveBeenCalled());
    await running;
    mocks.resource.mockRejectedValueOnce(
      new MonkeysApiError(401, "expired", "Expired."),
    );
    await session.command({
      type: "resource",
      requestId: crypto.randomUUID(),
      resource: "balance",
      method: "GET",
    });
    await session.command({ type: "login" });
    const clears = mocks.clear.mock.calls.length;
    rejectStop(new MonkeysApiError(401, "expired", "Delayed stop expired."));
    await stop;
    expect(mocks.clear).toHaveBeenCalledTimes(clears);
    expect(events.filter((event) => event.type === "state").at(-1)).toMatchObject({
      state: { phase: "ready", user: { name: "Synthetic User" } },
    });
  });
});
