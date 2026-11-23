"use client";
import { CircleDollarSignIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  type AgentPriceNotice,
  useAgentPriceNotice,
} from "@/hooks/use-agent-price-notice";
import { formatCredits } from "@/lib/billing/format";
import type { PriceBreakdown, PriceBreakdownRow } from "@/lib/billing/price-breakdown";
export function CreditsUnit() {
  const t = useTranslations("composer.price");
  return (
    <span className="block font-normal text-[11px] text-muted-foreground">
      {t("creditsUnit")}
    </span>
  );
}
function Cells({ row }: { row: PriceBreakdownRow }) {
  return (
    <>
      <td className="py-2 text-right font-mono tabular-nums">
        {formatCredits(row.input)}
      </td>
      <td className="py-2 text-right font-mono tabular-nums">
        {formatCredits(row.output)}
      </td>
    </>
  );
}
function Percent({ value }: { value: number }) {
  const t = useTranslations("composer.price");
  return (
    <span className="ml-1.5 text-[11px] text-muted-foreground">
      {t("percent", { percent: value })}
    </span>
  );
}
function RuntimeFee({ creditsPerMinute }: { creditsPerMinute: number }) {
  const t = useTranslations("composer.price");
  return (
    <div
      className="mt-2.5 flex flex-col gap-1.5 rounded-[8px] bg-muted px-3 py-2.5 text-[12px]"
      data-testid="price-breakdown-sandbox"
    >
      <div className="flex items-baseline justify-between gap-3">
        <span>
          {t("runtimeFee")}
          <span className="ml-1.5 text-[11px] text-muted-foreground">
            {t("runtimeFeeHint")}
          </span>
        </span>
        <span className="shrink-0">
          {t.rich("runtimeFeeRate", {
            credits: creditsPerMinute,
            num: (chunks) => (
              <span className="font-mono font-semibold tabular-nums">{chunks}</span>
            ),
          })}
        </span>
      </div>
      <div className="flex justify-between gap-3 text-[11px] text-muted-foreground">
        <span>{t("runtimeFeeTenMinutes", { credits: creditsPerMinute * 10 })}</span>
        <span>{t("runtimeFeeHour", { credits: creditsPerMinute * 60 })}</span>
      </div>
    </div>
  );
}
function usePriceChangeNotice(
  agentHandle: string | undefined,
  scope: string | undefined,
  provided: AgentPriceNotice | undefined,
) {
  const own = useAgentPriceNotice(provided ? undefined : agentHandle, scope);
  const { changed, acknowledge } = provided ?? own;
  const sceneKey = `${scope ?? ""}|${agentHandle ?? ""}`;
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const noticeOpen = changed && dismissedKey !== sceneKey;
  useEffect(() => {
    if (!(noticeOpen && agentHandle)) {
      return;
    }
    const dismiss = () => setDismissedKey(sceneKey);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        dismiss();
      }
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [noticeOpen, agentHandle, sceneKey]);
  const onTriggerClick = () => {
    if (!changed) {
      return;
    }
    setDismissedKey(sceneKey);
    acknowledge();
  };
  return { noticeOpen, onTriggerClick };
}
export function PriceBreakdownShell({
  modelName,
  footnote,
  ownerRun = false,
  testId = "price-breakdown",
  agentHandle,
  noticeScope,
  priceNotice,
  side = "top",
  children,
}: {
  modelName: string;
  footnote: string;
  ownerRun?: boolean;
  testId?: string;
  agentHandle?: string;
  noticeScope?: string;
  priceNotice?: AgentPriceNotice;
  side?: "top" | "bottom";
  children: ReactNode;
}) {
  const t = useTranslations("composer.price");
  const [open, setOpen] = useState(false);
  const { noticeOpen, onTriggerClick } = usePriceChangeNotice(
    agentHandle,
    noticeScope,
    priceNotice,
  );
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <TooltipProvider>
        <Tooltip open={noticeOpen}>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button
                aria-label={t("trigger")}
                className="composer-control composer-control-icon composer-control-muted"
                data-testid={`${testId}-trigger`}
                onClick={onTriggerClick}
                title={t("trigger")}
                type="button"
              >
                <CircleDollarSignIcon className="size-4" />
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent
            className="max-w-[260px] text-left"
            data-testid="price-change-notice"
            side="top"
            sideOffset={6}
          >
            {t("changedNotice")}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent
        aria-label={t("title")}
        className="max-h-[var(--radix-popover-content-available-height)] w-[360px] max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-[12px] p-4"
        collisionPadding={12}
        data-testid={`${testId}-popover`}
        side={side}
        sideOffset={8}
      >
        <PriceBreakdownContent
          footnote={footnote}
          modelName={modelName}
          ownerRun={ownerRun}
        >
          {children}
        </PriceBreakdownContent>
      </PopoverContent>
    </Popover>
  );
}
export function PriceBreakdownContent({
  modelName,
  footnote,
  ownerRun = false,
  children,
}: {
  modelName: string;
  footnote: string;
  ownerRun?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("composer.price");
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold text-[16px] text-foreground leading-6 tracking-[-0.01em]">
            {t("title")}
          </h2>
          <p
            className="mt-0.5 truncate text-[12px] text-muted-foreground"
            data-testid="price-breakdown-model"
          >
            {modelName}
          </p>
        </div>
      </div>
      {children}
      <p className="mt-3 text-[11px] text-muted-foreground leading-[1.8]">
        {footnote}
        {ownerRun ? (
          <span data-testid="price-breakdown-owner-note"> {t("ownerNote")}</span>
        ) : null}
      </p>
    </>
  );
}
export function PriceBreakdownPopover({
  breakdown,
  modelName,
  agentHandle,
  noticeScope,
  priceNotice,
  side,
}: {
  breakdown: PriceBreakdown;
  modelName: string;
  agentHandle?: string;
  noticeScope?: string;
  priceNotice?: AgentPriceNotice;
  side?: "top" | "bottom";
}) {
  const t = useTranslations("composer.price");
  return (
    <PriceBreakdownShell
      agentHandle={agentHandle}
      footnote={t(breakdown.freeModelFee ? "freeModelFootnote" : "footnote")}
      modelName={modelName}
      noticeScope={noticeScope}
      ownerRun={breakdown.ownerRun}
      priceNotice={priceNotice}
      side={side}
    >
      <table
        aria-label={t("tableLabel")}
        className="mt-3 w-full table-fixed border-collapse text-[12px]"
        data-testid="price-breakdown-table"
      >
        <thead>
          <tr className="text-[11px] text-muted-foreground">
            <th className="w-[34%] pb-2.5 text-left font-normal" scope="col">
              {t("component")}
            </th>
            <th className="pb-2.5 text-right font-normal align-bottom" scope="col">
              {t("input")}
            </th>
            <th className="pb-2.5 text-right font-normal align-bottom" scope="col">
              {t("output")}
            </th>
          </tr>
        </thead>
        <tbody className="[&>tr:first-child>td]:border-border [&>tr:first-child>td]:border-t">
          <tr data-testid="price-breakdown-model-row">
            <td className="py-2">{t("model")}</td>
            <Cells row={breakdown.model} />
          </tr>
          <tr data-testid="price-breakdown-platform-row">
            <td className="py-2">
              {t("platform")}
              <Percent value={breakdown.platformPercent} />
            </td>
            <Cells row={breakdown.platform} />
          </tr>
          {breakdown.agent ? (
            <tr data-testid="price-breakdown-agent-row">
              <td className="py-2">
                {t("agent")}
                <Percent value={breakdown.agent.percent} />
              </td>
              <Cells row={breakdown.agent} />
            </tr>
          ) : null}
        </tbody>
        <tfoot>
          <tr
            className="font-semibold text-[14px] [&>td]:border-border [&>td]:border-t [&>td]:pt-2.5"
            data-testid="price-breakdown-total-row"
          >
            <td className="py-2">
              {t("total")}
              <CreditsUnit />
            </td>
            <Cells row={breakdown.total} />
          </tr>
        </tfoot>
      </table>
      {breakdown.sandbox ? (
        <RuntimeFee creditsPerMinute={breakdown.sandbox.creditsPerMinute} />
      ) : null}
    </PriceBreakdownShell>
  );
}
