"use client";
import {
  ArrowRightIcon,
  CalendarIcon,
  HelpCircleIcon,
  SparklesIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { usePricingDialog } from "@/components/membership/pricing-dialog-provider";
import type { CreditBalance } from "@/hooks/use-credit-balance";
import { useMembership } from "@/hooks/use-membership";
import { useSettingsHash } from "@/hooks/use-settings-hash";
import { DAILY_REFRESH_GRANT } from "@/lib/billing/constants";
import { canShowMembershipUpgrade } from "@/lib/membership/billing-availability";
const usageLinkClass =
  "flex w-full items-center justify-between rounded-md border border-border/60 px-3 py-2 text-sm transition-colors hover:bg-muted";
export function CreditsPopover({
  balance,
  resetTime,
}: {
  balance: CreditBalance | undefined;
  resetTime: string;
}) {
  const t = useTranslations("nav");
  const { openPricing } = usePricingDialog();
  const { open } = useSettingsHash();
  const { data: membership } = useMembership();
  const available = balance?.available ?? balance?.totalBalance ?? 0;
  const freeBalance = balance?.buckets.free ?? 0;
  const dailyRefreshBalance = balance?.buckets.daily ?? 0;
  const configuredDailyGrant =
    membership?.freeDailyRefresh?.grant ?? DAILY_REFRESH_GRANT;
  return (
    <div
      className="grid gap-3"
      data-membership-ready={membership !== undefined}
      data-testid="membership-ready-credits-popover"
    >
      <CreditRow
        icon={<SparklesIcon className="size-4 text-blue-500" />}
        label={t("credits")}
        value={available}
      />
      <div className="flex items-center justify-between text-muted-foreground text-xs">
        <span>{t("freeCredits")}</span>
        <span>{freeBalance.toLocaleString()}</span>
      </div>

      <CreditRow
        icon={<CalendarIcon className="size-4 text-emerald-500" />}
        label={t("dailyRefresh")}
        value={dailyRefreshBalance}
      />
      <div className="text-muted-foreground text-xs">
        {t("refreshDaily", {
          amount: configuredDailyGrant.toLocaleString(),
          time: resetTime,
        })}
      </div>

      <button className={usageLinkClass} onClick={() => open("billing")} type="button">
        <span>{t("viewUsage")}</span>
        <ArrowRightIcon className="size-4" />
      </button>
      {canShowMembershipUpgrade(membership) ? (
        <button className={usageLinkClass} onClick={openPricing} type="button">
          <span>{t("upgrade")}</span>
          <ArrowRightIcon className="size-4" />
        </button>
      ) : null}
    </div>
  );
}
function CreditRow({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
}) {
  return (
    <div className="flex items-center gap-2">
      {icon}
      <span className="font-medium">{label}</span>
      <HelpCircleIcon className="size-3.5 text-muted-foreground" />
      <span className="ml-auto font-semibold">{value.toLocaleString()}</span>
    </div>
  );
}
