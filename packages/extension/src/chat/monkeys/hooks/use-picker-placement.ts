"use client";
import { type RefObject, useLayoutEffect, useState } from "react";
import {
  type PickerPlacement,
  pickerPlacement,
} from "@/components/model-picker/picker-placement";
export function usePickerPlacement(
  trigger: RefObject<HTMLButtonElement>,
  open: boolean,
  preferredSide: PickerPlacement["side"],
) {
  const [placement, setPlacement] = useState<PickerPlacement>({
    side: preferredSide,
    sideOffset: 4,
  });
  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    const update = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) {
        return;
      }
      const next = pickerPlacement(rect, window.innerHeight, preferredSide);
      setPlacement((current) =>
        current.side === next.side && current.sideOffset === next.sideOffset
          ? current
          : next,
      );
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, preferredSide, trigger]);
  return placement;
}
