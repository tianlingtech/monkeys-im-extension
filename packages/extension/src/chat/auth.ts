import { z } from "zod";
import { MonkeysApi, MonkeysApiError } from "./api.js";
import { DEFAULT_SERVER_ORIGIN } from "./server-origin.js";
import { AccountLocaleSchema, type UiLocale } from "./locales.js";

const CredentialSchema = z
  .object({
    token: z
      .string()
      .min(1)
      .max(8192)
      .regex(/^[A-Za-z0-9._~+\/-]+=*$/),
  })
  .strict();
const DeviceSchema = z.object({
  device_code: z.string().min(1).max(512),
  user_code: z.string().min(1).max(64),
  verification_uri: z.url(),
  verification_uri_complete: z.url().optional(),
  interval: z.number().int().min(1).max(60),
  expires_in: z.number().int().min(1).max(3600),
});
const TokenSchema = z.object({
  access_token: CredentialSchema.shape.token,
  token_type: z.literal("Bearer"),
  scope: z.string(),
});
const ProfileSchema = z.object({
  locale: AccountLocaleSchema,
  name: z.string().max(256).nullable(),
  username: z.string().max(256).nullable().optional(),
});

export function verificationUrl(
  raw: z.infer<typeof DeviceSchema>,
  origin = DEFAULT_SERVER_ORIGIN,
): string {
  const url = new URL(raw.verification_uri_complete ?? raw.verification_uri);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    !["/account/cli-auth", "/account/mie-auth"].includes(url.pathname)
  ) {
    throw new Error("Monkeys 返回了无效的授权地址.");
  }
  if (!raw.verification_uri_complete) url.searchParams.set("code", raw.user_code);
  return url.href;
}

export class MonkeysAuth {
  private generation = 0;
  private readonly storageKey: string;

  constructor(private readonly api: MonkeysApi) {
    this.storageKey = `mie.monkeys.auth.v1:${api.origin}`;
  }

  async load(): Promise<boolean> {
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    const stored = await chrome.storage.local.get(this.storageKey);
    if (stored[this.storageKey] === undefined) return false;
    const parsed = CredentialSchema.safeParse(stored[this.storageKey]);
    if (!parsed.success) {
      await this.clear();
      throw new Error("本地登录状态无效, 请重新登录.");
    }
    this.api.setToken(parsed.data.token);
    return true;
  }

  async profile(signal?: AbortSignal): Promise<{ name: string; locale: UiLocale }> {
    const profile = await this.api.json("/api/account/profile", ProfileSchema, {
      signal,
    });
    return {
      name: profile.name || profile.username || "Monkeys",
      locale: profile.locale,
    };
  }

  async login(signal: AbortSignal, onCode: (code: string) => void): Promise<void> {
    const generation = ++this.generation;
    const device = await this.device(signal);
    signal.throwIfAborted();
    const deadline = Date.now() + device.expires_in * 1000;
    onCode(device.user_code);
    const tab = await chrome.tabs.create({
      url: verificationUrl(device, this.api.origin),
      active: true,
    });
    try {
      await this.poll(device, deadline, generation, signal);
    } finally {
      await this.closeApprovalTab(tab.id);
    }
  }

  async logout(): Promise<void> {
    try {
      await this.api.request("/api/cli-auth/revoke", { method: "POST" });
    } finally {
      await this.clear();
    }
  }

  async clear(): Promise<void> {
    this.generation += 1;
    this.api.setToken(undefined);
    await chrome.storage.local.remove(this.storageKey);
  }

  private async device(signal: AbortSignal) {
    try {
      return await this.api.json(
        "/api/cli-auth/device",
        DeviceSchema,
        {
          method: "POST",
          body: new URLSearchParams({ client_id: "monkeys-mie" }),
          signal,
        },
        false,
      );
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof MonkeysApiError &&
        error.code === "service_access_required"
      ) {
        try {
          await chrome.tabs.create({ url: this.api.origin, active: true });
        } catch (openError) {
          console.error("Monkeys service access page open failed.", {
            reason:
              openError instanceof Error ? openError.name : "Unknown browser error.",
          });
          throw new Error(
            "无法打开服务网站, 请手动打开配置的聊天服务地址完成访问授权.",
          );
        }
        throw new Error("请在新开的网页完成访问授权, 然后返回 MIE 重试登录.");
      }
      throw error;
    }
  }

  private async poll(
    device: z.infer<typeof DeviceSchema>,
    deadline: number,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    let interval = device.interval * 1000;
    while (Date.now() < deadline) {
      await delay(interval, signal);
      let token: z.infer<typeof TokenSchema>;
      try {
        token = await this.api.json(
          "/api/cli-auth/token",
          TokenSchema,
          {
            method: "POST",
            signal,
            body: new URLSearchParams({
              client_id: "monkeys-mie",
              grant_type: "urn:ietf:params:oauth:grant-type:device_code",
              device_code: device.device_code,
            }),
          },
          false,
        );
      } catch (error) {
        if (error instanceof MonkeysApiError) {
          if (error.code === "authorization_pending") continue;
          if (error.code === "slow_down") {
            interval += 5000;
            continue;
          }
          if (error.code === "access_denied") throw new Error("登录授权已拒绝.");
          if (error.code === "expired_token")
            throw new Error("登录授权已过期, 请重试.");
        }
        throw error;
      }
      signal.throwIfAborted();
      if (generation !== this.generation) throw new Error("登录已取消.");
      if (token.scope !== "mie") throw new Error("Monkeys 返回了错误的登录权限.");
      await chrome.storage.local.set({
        [this.storageKey]: { token: token.access_token },
      });
      if (signal.aborted || generation !== this.generation) {
        await chrome.storage.local.remove(this.storageKey);
        signal.throwIfAborted();
        throw new Error("登录已取消.");
      }
      this.api.setToken(token.access_token);
      return;
    }
    throw new Error("登录授权已过期, 请重试.");
  }

  private async closeApprovalTab(id: number | undefined): Promise<void> {
    if (id === undefined) return;
    try {
      const tab = await chrome.tabs.get(id);
      const url = tab.url ? new URL(tab.url) : undefined;
      if (
        url?.origin === this.api.origin &&
        ["/account/cli-auth", "/account/mie-auth"].includes(url.pathname)
      ) {
        await chrome.tabs.remove(id);
      }
    } catch (error) {
      console.warn("Login approval tab cleanup failed.", {
        reason: error instanceof Error ? error.name : "Unknown tab error.",
      });
    }
  }
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
  });
}
