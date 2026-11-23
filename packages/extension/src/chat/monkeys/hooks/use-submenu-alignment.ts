"use client";
import { type RefObject, useLayoutEffect, useState } from "react";
export function useSubmenuAlignment(
  triggerRef: RefObject<HTMLDivElement | null>,
  open: boolean,
) {
  const [content, contentRef] = useState<HTMLDivElement | null>(null);
  const [alignOffset, setAlignOffset] = useState(0);
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const firstItem = content?.querySelector<HTMLElement>(
      '[role="menuitemradio"], [role="menuitem"]',
    );
    if (!(open && trigger && content && firstItem)) {
      return;
    }
    const update = () => {
      setAlignOffset(
        trigger.offsetHeight / 2 - firstItem.offsetTop - firstItem.offsetHeight / 2,
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(trigger);
    observer.observe(firstItem);
    observer.observe(content);
    return () => observer.disconnect();
  }, [content, open, triggerRef]);
  return { alignOffset, contentRef };
}
