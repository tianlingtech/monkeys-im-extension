"use client";
import { ChevronDownIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { SelectItem } from "@/components/ui/select";
import { cn } from "@/lib/utils";
export const TIER_TOGGLE_VALUE = "__tier_toggle__";
function useTierToggleLabel(expanded: boolean, hiddenCount: number): string {
  const t = useTranslations("modelPicker");
  return expanded ? t("fewerModels") : t("moreModels", { count: hiddenCount });
}
export function ModelTierToggleLabel({
  expanded,
  hiddenCount,
}: {
  expanded: boolean;
  hiddenCount: number;
}) {
  return useTierToggleLabel(expanded, hiddenCount);
}
function MoreModelsRowContent({
  expanded,
  label,
}: {
  expanded: boolean;
  label: string;
}) {
  return (
    <span className="flex items-center gap-1.5">
      <ChevronDownIcon
        className={cn(
          "size-3.5 transition-transform duration-150",
          expanded && "rotate-180",
        )}
      />
      <span className="tabular-nums">{label}</span>
    </span>
  );
}
export function MoreModelsRow({
  expanded,
  hiddenCount,
  onToggle,
  className,
}: {
  expanded: boolean;
  hiddenCount: number;
  onToggle: () => void;
  className?: string;
}) {
  const label = useTierToggleLabel(expanded, hiddenCount);
  return (
    <button
      aria-expanded={expanded}
      className={cn(
        "flex w-full items-center rounded-lg px-3 py-2 text-left",
        "font-medium text-[12.5px] text-muted-foreground transition-colors",
        "hover:bg-muted hover:text-foreground",
        className,
      )}
      onClick={onToggle}
      onPointerDown={(event) => event.preventDefault()}
      type="button"
    >
      <MoreModelsRowContent expanded={expanded} label={label} />
    </button>
  );
}
export function MoreModelsSelectItem({
  expanded,
  hiddenCount,
  className,
}: {
  expanded: boolean;
  hiddenCount: number;
  className?: string;
}) {
  const label = useTierToggleLabel(expanded, hiddenCount);
  return (
    <SelectItem
      className={cn("font-medium text-muted-foreground", className)}
      textValue={label}
      value={TIER_TOGGLE_VALUE}
    >
      <MoreModelsRowContent expanded={expanded} label={label} />
    </SelectItem>
  );
}
