import { z } from "zod";
import {
  DEFAULT_SERVER_ORIGIN,
  SERVER_SETTINGS_PORT,
  ServerOriginSchema,
} from "./server-origin.js";
import { AccountLocaleSchema, type UiLocale } from "./locales.js";
import { uiText } from "./ui-messages.js";
import { noticeText } from "./notice-language.js";

const ResponseSchema = z.union([
  z
    .object({
      origin: ServerOriginSchema,
      locale: AccountLocaleSchema,
      saved: z.boolean(),
    })
    .strict(),
  z.object({ error: z.string().max(1000) }).strict(),
]);

export function initializeServerOptions(onLocale: (locale: UiLocale) => void): void {
  let locale: UiLocale = "en";
  const form = document.querySelector<HTMLFormElement>("#server-form")!;
  const input = document.querySelector<HTMLInputElement>("#server-origin")!;
  const save = document.querySelector<HTMLButtonElement>("#server-save")!;
  const status = document.querySelector<HTMLElement>("#server-status")!;
  const error = document.querySelector<HTMLElement>("#server-error")!;
  const port = chrome.runtime.connect({ name: SERVER_SETTINGS_PORT });
  port.onMessage.addListener((raw: unknown) => {
    const result = ResponseSchema.safeParse(raw);
    save.disabled = false;
    if (!result.success) {
      error.textContent = "Cannot read server settings. Reopen Options.";
      return;
    }
    if ("error" in result.data) {
      error.textContent = noticeText(result.data.error, locale);
      return;
    }
    locale = result.data.locale;
    onLocale(locale);
    input.value =
      result.data.origin === DEFAULT_SERVER_ORIGIN ? "" : result.data.origin;
    status.textContent = result.data.saved ? uiText(locale, "serverSaved") : "";
    error.textContent = "";
  });
  port.onDisconnect.addListener(() => {
    save.disabled = true;
    error.textContent = "Settings disconnected. Reopen Options.";
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const parsed = ServerOriginSchema.safeParse(input.value);
    status.textContent = "";
    if (!parsed.success) {
      error.textContent =
        "Use an HTTPS origin without paths, credentials or query parameters. HTTP is allowed for local testing.";
      return;
    }
    error.textContent = "";
    save.disabled = true;
    port.postMessage({ type: "set", origin: parsed.data });
  });
  port.postMessage({ type: "get" });
}
