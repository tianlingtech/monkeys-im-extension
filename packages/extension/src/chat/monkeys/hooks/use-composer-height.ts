"use client";
import { type RefObject, useLayoutEffect } from "react";
const COMPOSER_MAX_LINES = 10;
export function useComposerHeight(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
) {
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input) {
      return;
    }
    const resize = () => {
      const style = getComputedStyle(input);
      const padding =
        Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
      const borders =
        Number.parseFloat(style.borderTopWidth) +
        Number.parseFloat(style.borderBottomWidth);
      const limit = Math.ceil(
        Number.parseFloat(style.lineHeight) * COMPOSER_MAX_LINES + padding + borders,
      );
      input.style.maxHeight = `${limit}px`;
      input.style.height = "auto";
      input.style.overflowY = "hidden";
      const contentHeight = input.scrollHeight + borders;
      input.style.height = `${Math.min(limit, Math.max(Number.parseFloat(style.minHeight), contentHeight))}px`;
      input.style.overflowY = contentHeight > limit ? "auto" : "hidden";
      input.dataset.valueLength = String(value.length);
    };
    resize();
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth !== width) {
        width = input.clientWidth;
        resize();
      }
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [ref, value]);
}
