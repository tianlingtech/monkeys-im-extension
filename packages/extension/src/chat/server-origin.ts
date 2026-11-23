import { z } from "zod";

export const DEFAULT_SERVER_ORIGIN = "https://monkeys.im";
export const SERVER_STORAGE_KEY = "mie.chatServer.v1";
export const SERVER_SETTINGS_PORT = "mie.chatServer.settings.v1";

export const ServerOriginSchema = z
  .string()
  .trim()
  .max(2048)
  .transform((value, ctx) => {
    if (!value) return DEFAULT_SERVER_ORIGIN;
    try {
      if (/[\u0000-\u0020\u007f]/.test(value)) throw new Error();
      const url = new URL(value);
      const localHttp =
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (
        (url.protocol !== "https:" && !localHttp) ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
      )
        throw new Error();
      return url.origin;
    } catch {
      ctx.addIssue({
        code: "custom",
        message:
          "请输入 HTTPS 网站地址, 不要包含路径、账号或查询参数. 本机调试可用 HTTP.",
      });
      return z.NEVER;
    }
  });

export const StoredServerSchema = z.object({ origin: ServerOriginSchema }).strict();

export async function readServerOrigin(): Promise<string> {
  const stored = await chrome.storage.local.get(SERVER_STORAGE_KEY);
  return stored[SERVER_STORAGE_KEY] === undefined
    ? DEFAULT_SERVER_ORIGIN
    : StoredServerSchema.parse(stored[SERVER_STORAGE_KEY]).origin;
}
