import { cn } from "@/lib/utils";
export type PickerSurface = "composer" | "chip" | "column";
export const SUBMENU_COLLISION_PADDING = 16;
const SUBMENU_SCROLL = cn(
  "max-h-[calc(100dvh-2rem)]",
  "overflow-y-auto data-[state=closed]:hidden",
);
export type PickerSurfaceStyle = {
  side: "top" | "bottom";
  content: string;
  label: string;
  row: string;
  modelRow: string;
  submenu: string;
  detailed: boolean;
};
const composerStyle: PickerSurfaceStyle = {
  side: "top",
  content: cn(
    "w-[292px]! min-w-0 max-w-[calc(100vw-1.5rem)] rounded-[12px] p-1.5",
    "max-h-[var(--radix-dropdown-menu-content-available-height)]!",
    "shadow-[var(--shadow-float)]",
  ),
  label: "px-3 py-2 text-[11.5px]",
  row: "composer-menu-row",
  modelRow: cn(
    "gap-2",
    "[&_[data-slot=dropdown-menu-radio-item-indicator]]:text-blue-500",
  ),
  submenu: cn(
    "relative w-56 rounded-[14px] p-1.5 shadow-[var(--shadow-float)]",
    SUBMENU_SCROLL,
  ),
  detailed: true,
};
export const PICKER_SURFACES: Record<PickerSurface, PickerSurfaceStyle> = {
  composer: composerStyle,
  chip: { ...composerStyle, side: "bottom" },
  column: { ...composerStyle, side: "bottom" },
};
