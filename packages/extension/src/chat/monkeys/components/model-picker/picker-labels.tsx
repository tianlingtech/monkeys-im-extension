import { LockKeyholeIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { PickerMark } from "@/lib/db/schema";
import {
  compareMembershipTier,
  type MembershipTier,
  type PaidMembershipTier,
} from "@/lib/membership/shared";
import { cn } from "@/lib/utils";
export function lockedTier(
  viewerTier: MembershipTier,
  requiredTier: MembershipTier | undefined,
): PaidMembershipTier | null {
  if (
    !requiredTier ||
    requiredTier === "free" ||
    compareMembershipTier(viewerTier, requiredTier) >= 0
  ) {
    return null;
  }
  return requiredTier;
}
export function TierLock({ tier }: { tier: PaidMembershipTier }) {
  const t = useTranslations("admin.models");
  const tLock = useTranslations("tierLock");
  const label = t(`membershipTier${tier.charAt(0).toUpperCase()}${tier.slice(1)}`);
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground uppercase">
      <LockKeyholeIcon aria-hidden="true" className="size-3" />
      <span aria-hidden="true">{label}</span>
      <span className="sr-only">
        {tLock("requires", { tier: label.toUpperCase() })}
      </span>
    </span>
  );
}
export function DefaultBadge({ label }: { label: string }) {
  return (
    <span className="shrink-0 rounded-full bg-muted px-1.5 py-px font-medium text-[10px] text-muted-foreground uppercase tracking-wide">
      {label}
    </span>
  );
}
export type PickerBadgeKind = "userDefault" | "suggested" | PickerMark;
const PICKER_BADGE_CLASS: Record<PickerBadgeKind, string> = {
  userDefault:
    "bg-violet-600/12 text-violet-700 dark:bg-violet-400/16 dark:text-violet-300",
  suggested: "bg-blue-600/12 text-blue-700 dark:bg-blue-500/18 dark:text-blue-300",
  hot: "bg-orange-600/12 text-orange-700 dark:bg-orange-400/16 dark:text-orange-300",
  new: "bg-emerald-600/12 text-emerald-700 dark:bg-emerald-400/14 dark:text-emerald-300",
};
const PICKER_BADGE_KEY = {
  userDefault: "markUserDefault",
  suggested: "markSuggested",
  hot: "markHot",
  new: "markNew",
} as const;
export type PickerRowBadge = PickerBadgeKind | "default";
export function pickerRowBadge({
  modelId,
  mark,
  suggestedModelId,
  userDefaultModelId,
  defaultModelId,
}: {
  modelId: string;
  mark: PickerMark | null | undefined;
  suggestedModelId?: string | null;
  userDefaultModelId?: string | null;
  defaultModelId?: string | null;
}): PickerRowBadge | null {
  if (userDefaultModelId && modelId === userDefaultModelId) {
    return "userDefault";
  }
  if (defaultModelId && modelId === defaultModelId) {
    return "default";
  }
  if (suggestedModelId && modelId === suggestedModelId) {
    return "suggested";
  }
  return mark ?? null;
}
export function pickerMarkKinds(badge: PickerRowBadge | null): PickerBadgeKind[] {
  return badge && badge !== "default" ? [badge] : [];
}
export function PickerMarkBadges({ kinds }: { kinds: PickerBadgeKind[] }) {
  const t = useTranslations("modelPicker");
  return kinds.map((kind) => (
    <span
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap rounded-md px-1.5 py-0.5 font-medium text-[10.5px] leading-[1.4]",
        PICKER_BADGE_CLASS[kind],
      )}
      data-picker-mark={kind}
      key={kind}
    >
      {t(PICKER_BADGE_KEY[kind])}
    </span>
  ));
}
