"use client";
import { useEffect, useRef, useState } from "react";
export function usePickerTriggerFocus() {
  const keyboard = useRef(false);
  const focused = useRef(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) {
        return;
      }
      keyboard.current = true;
      if (focused.current) {
        setVisible(true);
      }
    };
    const onPointerDown = () => {
      keyboard.current = false;
      setVisible(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
  return {
    "data-picker-input": visible ? "keyboard" : "pointer",
    onFocus: () => {
      focused.current = true;
      setVisible(keyboard.current);
    },
    onBlur: () => {
      focused.current = false;
    },
    onPointerMove: () => {
      keyboard.current = false;
      setVisible(false);
    },
  };
}
