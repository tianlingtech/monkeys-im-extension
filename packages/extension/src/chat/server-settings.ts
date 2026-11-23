import { z } from "zod";
import {
  DEFAULT_SERVER_ORIGIN,
  SERVER_STORAGE_KEY,
  ServerOriginSchema,
  StoredServerSchema,
  readServerOrigin,
} from "./server-origin.js";
import { readUiLocale } from "./locales.js";

const RequestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("get") }).strict(),
  z.object({ type: z.literal("set"), origin: ServerOriginSchema }).strict(),
]);

export function serveServerSettings(port: chrome.runtime.Port): void {
  if (
    port.sender?.id !== chrome.runtime.id ||
    port.sender.url !== chrome.runtime.getURL("options.html")
  ) {
    port.disconnect();
    return;
  }
  let connected = true;
  let pending: Promise<void> = Promise.resolve();
  port.onDisconnect.addListener(() => {
    connected = false;
  });
  port.onMessage.addListener((raw: unknown) => {
    const parsed = RequestSchema.safeParse(raw);
    if (!parsed.success) {
      if (connected) port.postMessage({ error: "服务地址无效, 请检查后重试." });
      return;
    }
    pending = pending
      .then(async () => {
        const message = parsed.data;
        if (message.type === "set") {
          await chrome.storage.local.setAccessLevel({
            accessLevel: "TRUSTED_CONTEXTS",
          });
          const stored = await chrome.storage.local.get(SERVER_STORAGE_KEY);
          const previous = StoredServerSchema.safeParse(stored[SERVER_STORAGE_KEY]);
          const current =
            stored[SERVER_STORAGE_KEY] === undefined
              ? DEFAULT_SERVER_ORIGIN
              : previous.success
                ? previous.data.origin
                : undefined;
          if (message.origin !== current) {
            if (message.origin === DEFAULT_SERVER_ORIGIN) {
              await chrome.storage.local.remove(SERVER_STORAGE_KEY);
            } else
              await chrome.storage.local.set({
                [SERVER_STORAGE_KEY]: { origin: message.origin },
              });
          }
        }
        const origin = await readServerOrigin();
        const locale = await readUiLocale(origin);
        if (connected)
          port.postMessage({ origin, locale, saved: message.type === "set" });
      })
      .catch((error: unknown) => {
        console.error("Chat server settings failed.", {
          reason: error instanceof Error ? error.name : "Unknown storage failure.",
        });
        if (connected) port.postMessage({ error: "无法读取或保存服务地址, 请重试." });
      });
  });
}
