"use client";
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
export function usePickerPointerGuard(compact: boolean) {
  const pointerDownInside = useRef(false);
  const [keyboard, setKeyboard] = useState(false);
  return {
    "data-picker-input": keyboard ? "keyboard" : "pointer",
    onOpenAutoFocus: () => {
      pointerDownInside.current = false;
      setKeyboard(document.activeElement?.matches(":focus-visible") ?? false);
    },
    onPointerDownCapture: () => {
      pointerDownInside.current = true;
      setKeyboard(false);
    },
    onPointerMoveCapture: () => setKeyboard(false),
    onKeyDownCapture: (event: KeyboardEvent) => {
      if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) {
        setKeyboard(true);
      }
    },
    onPointerUpCapture: (event: PointerEvent) => {
      if (compact && !pointerDownInside.current) {
        event.preventDefault();
        event.stopPropagation();
      }
      pointerDownInside.current = false;
    },
  };
}
