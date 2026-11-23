import { z } from "zod";
import { KEY_HOLD_MAX_MS } from "@mie/tool-defs/schemas";
import type { UiLocale } from "./locales.js";
import { uiText } from "./ui-messages.js";

const PointSchema = z.tuple([z.number().finite(), z.number().finite()]);
const PreviewSchema = z.object({
  action: z.string().optional(),
  value: z.union([z.string(), z.boolean(), z.number().finite()]).optional(),
  clear: z.literal(true).optional(),
  text: z.string().optional(),
  keyboardButton: z.string().optional(),
  holdMs: z.number().int().min(0).max(KEY_HOLD_MAX_MS).optional(),
  modifiers: z.array(z.enum(["Control", "Alt", "Shift", "Meta"])).optional(),
  url: z.string().optional(),
  targetUrls: z.array(z.string()).optional(),
  tabIds: z.array(z.number().int()).optional(),
  coordinate: PointSchema.optional(),
  toCoordinate: PointSchema.optional(),
  clickCount: z.number().int().min(1).max(3).optional(),
  direction: z.enum(["up", "down", "left", "right"]).optional(),
  distance: z.number().finite().positive().optional(),
  milliseconds: z.number().finite().nonnegative().optional(),
});
type Preview = z.infer<typeof PreviewSchema>;
type Translate = (key: string, values?: Record<string, string | number>) => string;
const point = (value: [number, number]) => `(${value.join(", ")})`;
const quote = (value: string | boolean | number) => `“${String(value)}”`;

function computerSummary(value: Preview, t: Translate): string | undefined {
  switch (value.action) {
    case "key": {
      if (!value.keyboardButton) return;
      const key = value.keyboardButton === " " ? "Space" : value.keyboardButton;
      const modifiers = (value.modifiers ?? []).map((item) =>
        item === "Control" ? "Ctrl" : item);
      const keys = [...modifiers, key].join("+");
      const label = value.holdMs ? `${keys} (${value.holdMs} ms)` : keys;
      return t("actionPress", { keys: label });
    }
    case "type":
      return value.text === undefined ? undefined
        : t("actionType", { value: quote(value.text) });
    case "click":
      return t("actionClick", {
        target: value.coordinate ? point(value.coordinate) : t("actionElement"),
        count: value.clickCount ?? 1,
      });
    case "drag":
      return value.coordinate && value.toCoordinate
        ? t("actionDrag", { from: point(value.coordinate), to: point(value.toCoordinate) })
        : undefined;
    case "scroll":
      return value.direction && value.distance !== undefined
        ? t("actionScroll", {
            direction: t(`actionDirection_${value.direction}`),
            distance: value.distance,
          })
        : undefined;
    case "wait":
      return value.milliseconds === undefined ? undefined
        : t("actionWait", { seconds: value.milliseconds / 1000 });
    default:
      return undefined;
  }
}

function actionSummary(name: string, value: Preview, t: Translate) {
  switch (name) {
    case "mie_computer": return computerSummary(value, t);
    case "mie_tabs_create":
      return t(value.url ? "actionOpen" : "actionOpenBlank");
    case "mie_tabs_close":
      return value.tabIds?.length
        ? t("actionCloseTabs", { count: value.tabIds.length }) : undefined;
    case "mie_navigate":
      return value.url ? t("actionNavigate", { url: value.url }) : undefined;
    case "mie_form_input":
      return value.clear ? t("actionClear")
        : typeof value.value === "boolean"
          ? t(value.value ? "actionCheck" : "actionUncheck")
        : value.value === undefined ? undefined
        : t("actionSet", { value: quote(value.value) });
    default: return undefined;
  }
}

export function actionPreview(name: string, details: string, locale: UiLocale) {
  let raw: unknown;
  try {
    raw = JSON.parse(details);
  } catch {
    return undefined;
  }
  const parsed = PreviewSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const value = parsed.data;
  const t: Translate = (key, values) => uiText(locale, key, values);
  const summary = actionSummary(name, value, t);
  if (!summary) return undefined;
  return {
    summary,
    targets: name === "mie_tabs_create" && value.url
      ? [value.url] : (value.targetUrls ?? []),
    position: value.action === "scroll" && value.coordinate
      ? t("actionAt", { point: point(value.coordinate) }) : undefined,
  };
}
