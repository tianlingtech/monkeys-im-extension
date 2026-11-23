import { z } from "zod";
import {
  ProfileConfigSchema, ProfileNameSchema, ProfileNoteSchema, type ProfileConfig,
} from "@mie/tool-defs/profiles";

export const PROFILE_STORAGE_KEY = "mie.profile.v1";
const MessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("profile_get") }).strict(),
  z.object({ type: z.literal("profile_set_name"), name: ProfileNameSchema,
    note: ProfileNoteSchema.optional() }).strict(),
]);

export class ProfileSettings {
  public profile: ProfileConfig | undefined;
  public status = "connecting";
  private saving: Promise<void> = Promise.resolve();

  public constructor(private readonly reconnect: () => void) {}

  public async load(): Promise<void> {
    const stored = await chrome.storage.local.get(PROFILE_STORAGE_KEY);
    const raw = stored[PROFILE_STORAGE_KEY];
    this.profile = raw === undefined
      ? { id: crypto.randomUUID(), name: "default" } : ProfileConfigSchema.parse(raw);
    if (raw === undefined) {
      await chrome.storage.local.set({ [PROFILE_STORAGE_KEY]: this.profile });
    }
    chrome.runtime.onMessage.addListener(this.onMessage);
  }

  private readonly onMessage = (
    raw: unknown, sender: chrome.runtime.MessageSender,
    respond: (response: unknown) => void,
  ): boolean => {
    if (sender.id !== chrome.runtime.id
      || sender.url !== chrome.runtime.getURL("options.html")) return false;
    const parsed = MessageSchema.safeParse(raw);
    if (!parsed.success) {
      respond({ error: "Invalid profile settings request." });
      return false;
    }
    const message = parsed.data;
    const operation = this.saving.then(async () => {
      if (message.type === "profile_set_name") await this.rename(message.name, message.note);
      return { profile: this.profile, status: this.status };
    });
    this.saving = operation.then(() => undefined, () => undefined);
    void operation.then(respond, (error: unknown) => {
      console.error("Profile settings failed.", error);
      respond({ error: "Unable to save or read profile settings." });
    });
    return true;
  };

  private async rename(name: string, note?: string): Promise<void> {
    if (!this.profile) throw new Error("Profile settings are not ready.");
    if (this.profile.name === name && (note === undefined
      || this.profile.note === note)) return;
    const profile = ProfileConfigSchema.parse({ ...this.profile, name,
      ...(note === undefined ? {} : { note }) });
    await chrome.storage.local.set({ [PROFILE_STORAGE_KEY]: profile });
    this.profile = profile;
    this.status = "connecting";
    this.reconnect();
  }
}
