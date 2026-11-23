"use client";
import {
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useSubmenuAlignment } from "@/hooks/use-submenu-alignment";
export const SUBMENU_CLOSE_DELAY = 240;
export type HoverSubmenuState = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};
export function useHoverSubmenu(avoidOverflow = true, controlled?: HoverSubmenuState) {
  const triggerRef = useRef<HTMLDivElement>(null);
  const [sideOffset, setSideOffset] = useState(0);
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlled?.open ?? localOpen;
  const setOpen = controlled?.onOpenChange ?? setLocalOpen;
  const alignment = useSubmenuAlignment(triggerRef, open);
  useLayoutEffect(() => {
    if (!open || !avoidOverflow) {
      return;
    }
    const update = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) {
        return;
      }
      const width = Math.min(320, window.innerWidth - 32);
      const fitsBeside =
        Math.max(rect.left - 16, window.innerWidth - rect.right - 16) >= width;
      setSideOffset(fitsBeside ? 0 : 16 - rect.right);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, avoidOverflow]);
  const mouse = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  useEffect(() => cancelClose, [cancelClose]);
  useEffect(() => {
    if (!open) {
      cancelClose();
    }
  }, [open, cancelClose]);
  const scheduleClose = () => {
    if (timer.current !== null) {
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      setOpen(false);
    }, SUBMENU_CLOSE_DELAY);
  };
  const onOpenChange = (next: boolean) => {
    if (!next && mouse.current) {
      scheduleClose();
      return;
    }
    cancelClose();
    setOpen(next);
  };
  const pointerProps = {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === "mouse") {
        mouse.current = true;
        cancelClose();
        setOpen(true);
      }
    },
    onPointerLeave: (event: PointerEvent) => {
      if (event.pointerType === "mouse") {
        mouse.current = true;
        event.preventDefault();
        scheduleClose();
      }
    },
    onPointerDownCapture: (event: PointerEvent) => {
      mouse.current = event.pointerType === "mouse";
    },
    onKeyDownCapture: () => {
      mouse.current = false;
      cancelClose();
    },
  };
  const triggerProps = {
    ...pointerProps,
    onPointerEnter: (event: PointerEvent) => {
      pointerProps.onPointerEnter(event);
    },
    onPointerMove: (event: PointerEvent) => {
      if (event.pointerType === "mouse") {
        event.preventDefault();
      }
    },
  };
  return {
    ...alignment,
    open,
    onOpenChange,
    pointerProps,
    triggerProps,
    triggerRef,
    sideOffset,
  };
}
