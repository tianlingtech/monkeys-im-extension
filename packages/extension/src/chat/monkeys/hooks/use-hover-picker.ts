import { useEffect, useRef, type PointerEvent, type RefObject } from "react";
import { SUBMENU_CLOSE_DELAY } from "./use-hover-submenu";

export function useHoverPicker(
  open: boolean,
  setOpen: (open: boolean) => void,
  trigger: RefObject<HTMLButtonElement>,
) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fromHover = useRef(false);
  const cancelClose = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancelClose, []);
  useEffect(() => {
    if (!open) cancelClose();
  }, [open]);
  const pointerProps = {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || trigger.current?.matches(":disabled"))
        return;
      cancelClose();
      if (!open) {
        fromHover.current = true;
        setOpen(true);
      }
    },
    onPointerLeave: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      cancelClose();
      timer.current = setTimeout(() => {
        timer.current = null;
        setOpen(false);
      }, SUBMENU_CLOSE_DELAY);
    },
    onKeyDownCapture: () => {
      fromHover.current = false;
      cancelClose();
    },
  };
  return {
    pointerProps,
    onOpenChange: (next: boolean) => {
      cancelClose();
      setOpen(next);
    },
    onTriggerPointerDown: (event: PointerEvent) => {
      if (event.pointerType === "mouse" && open) event.preventDefault();
      else fromHover.current = false;
    },
    onAutoFocus: (event: Event) => {
      if (fromHover.current) event.preventDefault();
    },
  };
}
