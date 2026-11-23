import { z } from "zod";

export const supportedLocales = [
  "en",
  "zh-CN",
  "zh-TW",
  "ja",
  "ko",
  "es",
  "fr",
  "de",
  "pt-BR",
  "ru",
  "it",
  "vi",
  "id",
  "th",
  "hi",
  "tr",
] as const;
export const LocaleSchema = z.enum(supportedLocales);
export type UiLocale = z.infer<typeof LocaleSchema>;
export const AccountLocaleSchema = z.preprocess((raw) => {
  const parsed = LocaleSchema.safeParse(raw);
  return parsed.success ? parsed.data : "en";
}, LocaleSchema);
export const localeKey = (origin: string) => `mie.chatLocale.v1:${origin}`;
const pendingWrites = new Map<string, Promise<void>>();

export function writeUiLocale(origin: string, locale?: UiLocale): Promise<void> {
  const previous = pendingWrites.get(origin) ?? Promise.resolve();
  const write = previous.then(async () => {
    if (locale) await chrome.storage.session.set({ [localeKey(origin)]: locale });
    else await chrome.storage.session.remove(localeKey(origin));
  });
  const settled = write.then(
    () => undefined,
    () => undefined,
  );
  pendingWrites.set(origin, settled);
  void settled.then(() => {
    if (pendingWrites.get(origin) === settled) pendingWrites.delete(origin);
  });
  return write;
}

export async function readUiLocale(origin: string): Promise<UiLocale> {
  const stored = await chrome.storage.session.get(localeKey(origin));
  return AccountLocaleSchema.parse(stored[localeKey(origin)]);
}
