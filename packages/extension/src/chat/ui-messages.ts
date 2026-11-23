import { createTranslator } from "use-intl";
import { AccountLocaleSchema, type UiLocale } from "./locales.js";
import catalog0 from "./monkeys/messages/en.json";
import catalog1 from "./monkeys/messages/zh-CN.json";
import catalog2 from "./monkeys/messages/zh-TW.json";
import catalog3 from "./monkeys/messages/ja.json";
import catalog4 from "./monkeys/messages/ko.json";
import catalog5 from "./monkeys/messages/es.json";
import catalog6 from "./monkeys/messages/fr.json";
import catalog7 from "./monkeys/messages/de.json";
import catalog8 from "./monkeys/messages/pt-BR.json";
import catalog9 from "./monkeys/messages/ru.json";
import catalog10 from "./monkeys/messages/it.json";
import catalog11 from "./monkeys/messages/vi.json";
import catalog12 from "./monkeys/messages/id.json";
import catalog13 from "./monkeys/messages/th.json";
import catalog14 from "./monkeys/messages/hi.json";
import catalog15 from "./monkeys/messages/tr.json";

const catalogs = {
  en: catalog0,
  "zh-CN": catalog1,
  "zh-TW": catalog2,
  ja: catalog3,
  ko: catalog4,
  es: catalog5,
  fr: catalog6,
  de: catalog7,
  "pt-BR": catalog8,
  ru: catalog9,
  it: catalog10,
  vi: catalog11,
  id: catalog12,
  th: catalog13,
  hi: catalog14,
  tr: catalog15,
};
export function uiMessages(locale: UiLocale) {
  return catalogs[locale];
}
function createUiTranslator(locale: UiLocale) {
  return createTranslator({
    locale,
    messages: catalogs[locale].mie as Record<string, string>,
  });
}
const translators = new Map<UiLocale, ReturnType<typeof createUiTranslator>>();
export function uiText(
  locale: UiLocale,
  key: string,
  values?: Record<string, string | number>,
) {
  const translate = translators.get(locale) ?? createUiTranslator(locale);
  translators.set(locale, translate);
  return translate(key, values);
}
export function safeLocale(raw: unknown): UiLocale {
  return AccountLocaleSchema.parse(raw);
}
