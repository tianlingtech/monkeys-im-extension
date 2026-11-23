import type { PaidMembershipTier } from "@/lib/membership/shared";
import type { MouseEvent } from "react";
import { useServerOrigin } from "../../../server-context.js";

export function usePricingDialog() {
  const origin = useServerOrigin();
  const openPricing = (
    options?:
      | { highlightTier?: PaidMembershipTier; returnFocus?: HTMLElement | null }
      | MouseEvent,
  ) => {
    const url = new URL("/pricing", origin);
    if (options && "highlightTier" in options && options.highlightTier) {
      url.hash = options.highlightTier;
    }
    void chrome.tabs.create({ url: url.href });
  };
  return { open: openPricing, openPricing };
}
