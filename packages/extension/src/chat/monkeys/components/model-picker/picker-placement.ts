import { SUBMENU_COLLISION_PADDING } from "@/components/model-picker/picker-surface";
const MIN_PICKER_HEIGHT = 200;
const DEFAULT_SIDE_OFFSET = 4;
export type PickerPlacement = {
  side: "top" | "bottom";
  sideOffset: number;
};
export function pickerPlacement(
  trigger: {
    top: number;
    bottom: number;
  },
  viewportHeight: number,
  preferredSide: PickerPlacement["side"],
): PickerPlacement {
  const above = trigger.top - SUBMENU_COLLISION_PADDING - DEFAULT_SIDE_OFFSET;
  const below =
    viewportHeight - trigger.bottom - SUBMENU_COLLISION_PADDING - DEFAULT_SIDE_OFFSET;
  if (Math.max(above, below) >= MIN_PICKER_HEIGHT) {
    return { side: preferredSide, sideOffset: DEFAULT_SIDE_OFFSET };
  }
  return {
    side: "top",
    sideOffset: trigger.top - (viewportHeight - SUBMENU_COLLISION_PADDING),
  };
}
