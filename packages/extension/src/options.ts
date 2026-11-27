import { z } from "zod";
import {
  ProfileConfigSchema,
  ProfileNameSchema,
  ProfileNoteSchema,
} from "@mie/tool-defs/profiles";
import { initializeServerOptions } from "./chat/options-server.js";
import { uiText } from "./chat/ui-messages.js";
import type { UiLocale } from "./chat/locales.js";

let uiLocale: UiLocale = "en";

const ResponseSchema = z.object({
  profile: ProfileConfigSchema,
  status: z.string(),
});
const versionLabel = document.querySelector<HTMLElement>("#version")!;
try {
  const version = z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .parse(chrome.runtime.getManifest().version);
  versionLabel.textContent = `v${version}`;
} catch (error) {
  versionLabel.textContent = "Version unavailable";
  console.error("Unable to read the loaded extension version.", error);
}
const form = document.querySelector<HTMLFormElement>("form")!;
const name = document.querySelector<HTMLInputElement>("#name")!;
const note = document.querySelector<HTMLInputElement>("#note")!;
const status = document.querySelector<HTMLElement>("#status")!;
const error = document.querySelector<HTMLElement>("#error")!;
const save = document.querySelector<HTMLButtonElement>("button")!;
const readError = "Cannot read connection status. Reopen Options.";
const labels: Record<string, string> = {
  connecting: "Connecting...",
  online: "Connected",
  disconnected: "Disconnected, reconnecting...",
  PROFILE_CONFLICT: "Profile identity conflict. Choose a different profile name.",
  PROFILE_IDENTITY_MISMATCH: "Connection identity mismatch. Reconnect the profile.",
  NOT_SENT: "Connection failed. Check the local MIE bridge.",
};
let refreshId = 0;
let saving = false;
let polling = false;

async function refresh(request: unknown = { type: "profile_get" }): Promise<void> {
  const id = ++refreshId;
  let raw: unknown;
  try {
    raw = await chrome.runtime.sendMessage(request);
  } catch (cause) {
    if (id !== refreshId) return;
    throw cause;
  }
  if (id !== refreshId) return;
  const response = ResponseSchema.safeParse(raw);
  if (!response.success) throw new Error("Unable to read profile settings.");
  for (const [field, value] of [
    [name, response.data.profile.name], [note, response.data.profile.note ?? ""],
  ] as const) {
    if (saving || field.value === field.defaultValue) field.value = value;
    field.defaultValue = value;
  }
  const statusKeys: Record<string, string> = {
    connecting: "connecting",
    online: "connected",
    disconnected: "disconnected",
  };
  status.textContent = statusKeys[response.data.status]
    ? uiText(uiLocale, statusKeys[response.data.status]!)
    : (labels[response.data.status] ?? "Connection error");
  if (error.textContent === readError) error.textContent = "";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const parsed = ProfileNameSchema.safeParse(name.value);
  if (!parsed.success) {
    error.textContent =
      "Use 1-48 lowercase letters, digits, underscores or hyphens. Start with a letter or digit.";
    return;
  }
  const parsedNote = ProfileNoteSchema.safeParse(note.value);
  if (!parsedNote.success) {
    error.textContent = "Notes cannot exceed 200 characters.";
    return;
  }
  saving = true;
  save.disabled = true;
  error.textContent = "";
  void refresh({ type: "profile_set_name", name: parsed.data, note: parsedNote.data })
    .catch(() => {
      error.textContent = "Save failed. Try again.";
    })
    .finally(() => {
      saving = false;
      save.disabled = false;
    });
});

async function poll(): Promise<void> {
  if (saving || polling) return;
  polling = true;
  try {
    await refresh();
  } catch {
    error.textContent = readError;
  } finally {
    polling = false;
  }
}
poll();
setInterval(poll, 1500);

initializeServerOptions((locale) => {
  uiLocale = locale;
  document.documentElement.lang = locale;
  document.title = uiText(locale, "optionsTitle");
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    node.textContent = uiText(locale, node.dataset.i18n!);
  }
});
