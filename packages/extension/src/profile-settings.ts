import { z } from "zod";
import {
  ProfileConfigSchema, ProfileNameSchema, ProfileNoteSchema,
  type ProfileStatusFrameSchema, type ProfileConfig,
} from "@mie/tool-defs/profiles";

export const PROFILE_STORAGE_KEY = "mie.profile.v1";
const MANUAL_DEFAULT_KEY = "mie.profile.manualDefault";
const MessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("profile_get") }).strict(),
  z.object({ type: z.literal("profile_set_name"), name: ProfileNameSchema,
    note: ProfileNoteSchema.optional() }).strict(),
]);

export class ProfileSettings {
  private profile: ProfileConfig | undefined;
  public status = "connecting";
  private saving: Promise<void> = Promise.resolve();
  private manualDefault = false;
  private freshIdentity = false;
  private candidate?: ProfileConfig;

  public constructor(private readonly reconnect: () => void) {}

  public async load(): Promise<void> {
    const stored = await chrome.storage.local.get([
      PROFILE_STORAGE_KEY, MANUAL_DEFAULT_KEY,
    ]);
    const raw = stored[PROFILE_STORAGE_KEY];
    this.profile = raw === undefined
      ? { id: crypto.randomUUID(), name: "default" } : ProfileConfigSchema.parse(raw);
    if (raw === undefined) {
      this.freshIdentity = true;
      await chrome.storage.local.set({
        [PROFILE_STORAGE_KEY]: this.profile, [MANUAL_DEFAULT_KEY]: false,
      });
    } else {
      this.manualDefault = z.boolean().default(false).parse(stored[MANUAL_DEFAULT_KEY]);
    }
    chrome.runtime.onMessage.addListener(this.onMessage);
  }

  public get registrationProfile(): ProfileConfig | undefined {
    return this.candidate ?? this.profile;
  }

  public updateRegistration(
    frame: z.infer<typeof ProfileStatusFrameSchema>, current: () => boolean,
    nameTaken: boolean,
  ): Promise<void> {
    return this.enqueue(async () => {
      if (!current()) return;
      if (frame.status === "error") {
        this.status = frame.code ?? "NOT_SENT";
        this.candidate = frame.code === "PROFILE_CONFLICT" && !this.manualDefault
          && (nameTaken || this.freshIdentity)
          && this.profile?.name === "default" && !this.candidate
          ? { ...this.profile, name: `profile-${crypto.randomUUID().slice(0, 8)}` }
          : undefined;
        this.reconnect();
        return;
      }
      this.freshIdentity = false;
      if (this.candidate) {
        await chrome.storage.local.set({ [PROFILE_STORAGE_KEY]: this.candidate });
        this.profile = this.candidate;
        this.candidate = undefined;
      }
      if (current()) this.status = "online";
    });
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const operation = this.saving.then(work);
    this.saving = operation.then(() => undefined, () => undefined);
    return operation;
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
    const operation = this.enqueue(async () => {
      if (message.type === "profile_set_name") await this.rename(message.name, message.note);
      return { profile: this.profile, status: this.status };
    });
    void operation.then(respond, (error: unknown) => {
      console.error("Profile settings failed.", error);
      respond({ error: "Unable to save or read profile settings." });
    });
    return true;
  };

  private async rename(name: string, note?: string): Promise<void> {
    if (!this.profile) throw new Error("Profile settings are not ready.");
    const manualDefault = name === "default";
    if (!this.candidate && this.manualDefault === manualDefault
      && this.profile.name === name && (note === undefined
      || this.profile.note === note)) return;
    const profile = ProfileConfigSchema.parse({ ...this.profile, name,
      ...(note === undefined ? {} : { note }) });
    await chrome.storage.local.set({
      [PROFILE_STORAGE_KEY]: profile, [MANUAL_DEFAULT_KEY]: manualDefault,
    });
    this.manualDefault = manualDefault;
    this.candidate = undefined;
    this.profile = profile;
    this.status = "connecting";
    this.reconnect();
  }
}
