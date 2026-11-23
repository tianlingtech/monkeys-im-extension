"use client";
import { ChevronDownIcon, CircleAlertIcon, InfoIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef } from "react";
import { EffortSubmenu } from "@/components/model-picker/effort-submenu";
import {
  RowNote,
  usePickerAnnotations,
} from "@/components/model-picker/picker-annotations";
import {
  DefaultBadge,
  lockedTier,
  TierLock,
} from "@/components/model-picker/picker-labels";
import {
  type PickerSurfaceStyle,
  SUBMENU_COLLISION_PADDING,
} from "@/components/model-picker/picker-surface";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePickerPlacement } from "@/hooks/use-picker-placement";
import { usePickerPointerGuard } from "@/hooks/use-picker-pointer-guard";
import { descendingEffortLevels } from "@/lib/chat/effort-fallback";
import { commitUnlockedPickerSelection } from "@/lib/chat/picker-selection";
import { requiredTierForEffort } from "@/lib/membership/model-gating";
import type { MembershipTier, PaidMembershipTier } from "@/lib/membership/shared";
import { cn } from "@/lib/utils";
const EFFORT_PLACEHOLDER = "__model_default__";
function EffortItemLabel({
  level,
  isDefault,
  style,
}: {
  level: string;
  isDefault: boolean;
  style: PickerSurfaceStyle;
}) {
  const t = useTranslations("composer");
  const effortT = useTranslations("composer.effort");
  if (!style.detailed) {
    return <>{effortT("level", { level })}</>;
  }
  return (
    <>
      <span className="min-w-[5ch] flex-1 truncate">{effortT("level", { level })}</span>
      {level === "max" && !isDefault ? (
        <span
          aria-label={effortT("maxInfo")}
          className="shrink-0 text-muted-foreground"
          role="img"
          title={effortT("maxInfo")}
        >
          <InfoIcon aria-hidden="true" className="size-3.5" />
        </span>
      ) : null}
      {isDefault ? <DefaultBadge label={t("defaultBadge")} /> : null}
    </>
  );
}
type EffortItemsProps = {
  levels: string[];
  value: string;
  defaultLevel?: string | null;
  style: PickerSurfaceStyle;
  onChange: (effort: string) => void;
  viewerMembershipTier: MembershipTier;
  effortMembershipTiers?: Record<string, MembershipTier>;
  onLocked: (tier: PaidMembershipTier) => void;
};
function EffortRadioItem({ level, props }: { level: string; props: EffortItemsProps }) {
  const tier = lockedTier(
    props.viewerMembershipTier,
    requiredTierForEffort(
      { effortMembershipTiers: props.effortMembershipTiers },
      level,
    ),
  );
  const annotations = usePickerAnnotations();
  return (
    <DropdownMenuRadioItem
      className={cn(
        props.style.row,
        props.style.detailed && "gap-2 data-[state=checked]:font-medium",
        tier && "text-foreground",
      )}
      disabled={level !== props.value && annotations.effortDisabled?.(level)}
      onSelect={(event) => {
        if (tier) {
          event.preventDefault();
          props.onLocked(tier);
        }
      }}
      value={level}
    >
      <EffortItemLabel
        isDefault={level === props.defaultLevel}
        level={level}
        style={props.style}
      />
      {tier ? <TierLock tier={tier} /> : null}
      <RowNote text={annotations.effortNote?.(level)} />
    </DropdownMenuRadioItem>
  );
}
function EffortItems(props: EffortItemsProps) {
  const effortT = useTranslations("composer.effort");
  return (
    <>
      <DropdownMenuLabel className={props.style.label}>
        {effortT("label")}
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup
        onValueChange={(effort) =>
          commitUnlockedPickerSelection({
            locked: Boolean(
              lockedTier(
                props.viewerMembershipTier,
                requiredTierForEffort(
                  { effortMembershipTiers: props.effortMembershipTiers },
                  effort,
                ),
              ),
            ),
            onChange: props.onChange,
            value: effort,
          })
        }
        value={props.value}
      >
        {descendingEffortLevels(props.levels).map((level) => (
          <EffortRadioItem key={level} level={level} props={props} />
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}
function EffortPlaceholderItem({ style }: { style: PickerSurfaceStyle }) {
  const effortT = useTranslations("composer.effort");
  return (
    <DropdownMenuRadioGroup value={EFFORT_PLACEHOLDER}>
      <DropdownMenuRadioItem
        className={cn(style.row, style.detailed && "gap-2 font-medium")}
        onSelect={(event) => event.preventDefault()}
        value={EFFORT_PLACEHOLDER}
      >
        <span className={cn(style.detailed && "flex-1 truncate")}>
          {effortT("modelDefault")}
        </span>
      </DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  );
}
type EffortSectionProps = {
  levels: string[];
  value: string;
  defaultLevel?: string | null;
  nested: boolean;
  style: PickerSurfaceStyle;
  onChange: (effort: string) => void;
  viewerMembershipTier: MembershipTier;
  effortMembershipTiers?: Record<string, MembershipTier>;
  onLocked: (tier: PaidMembershipTier) => void;
};
function EffortOptions(props: EffortSectionProps) {
  return props.levels.length > 0 ? (
    <EffortItems {...props} />
  ) : (
    <EffortPlaceholderItem style={props.style} />
  );
}
export function EffortSection(props: EffortSectionProps) {
  const effortT = useTranslations("composer.effort");
  const items = <EffortOptions {...props} />;
  const valueLabel = props.value
    ? effortT("level", { level: props.value })
    : effortT("modelDefault");
  if (props.nested) {
    return (
      <EffortSubmenu
        label={effortT("label")}
        locked={Boolean(
          lockedTier(
            props.viewerMembershipTier,
            requiredTierForEffort(
              { effortMembershipTiers: props.effortMembershipTiers },
              props.value || props.defaultLevel || "",
            ),
          ),
        )}
        style={props.style}
        value={valueLabel}
      >
        {items}
      </EffortSubmenu>
    );
  }
  return (
    <>
      {props.levels.length === 0 ? (
        <DropdownMenuLabel className={props.style.label}>
          {effortT("label")}
        </DropdownMenuLabel>
      ) : null}
      {items}
    </>
  );
}
export function StandaloneEffortPicker({
  open,
  onOpenChange,
  readOnly,
  modelLocked,
  ...props
}: Omit<EffortSectionProps, "nested"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  readOnly: boolean;
  modelLocked: boolean;
}) {
  const t = useTranslations("composer");
  const effortT = useTranslations("composer.effort");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const placement = usePickerPlacement(triggerRef, open, props.style.side);
  const pointerGuard = usePickerPointerGuard(placement.sideOffset < 0);
  const level = props.value || props.defaultLevel || "";
  const label = effortT("level", { level });
  const accessibleLabel = effortT("selectorLabel", { level: label });
  const locked =
    !modelLocked &&
    Boolean(
      lockedTier(
        props.viewerMembershipTier,
        requiredTierForEffort(
          { effortMembershipTiers: props.effortMembershipTiers },
          level,
        ),
      ),
    );
  const contents = (
    <>
      {locked ? (
        <CircleAlertIcon
          aria-label={t("staleMembershipTier")}
          className="size-4 shrink-0 text-amber-500"
          data-testid="picker-effort-warning"
          role="img"
        />
      ) : null}
      <span>{label}</span>
    </>
  );
  const triggerClass = "composer-control group shrink-0 whitespace-nowrap";
  if (readOnly) {
    return (
      <span
        aria-label={accessibleLabel}
        className={triggerClass}
        role="note"
        title={accessibleLabel}
      >
        {contents}
      </span>
    );
  }
  return (
    <DropdownMenu onOpenChange={onOpenChange} open={open}>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={accessibleLabel}
          className={triggerClass}
          data-testid="reasoning-selector"
          ref={triggerRef}
          title={accessibleLabel}
          type="button"
        >
          {contents}
          <ChevronDownIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]:rotate-180"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        {...pointerGuard}
        align="end"
        className={cn(props.style.content, "w-max! min-w-56")}
        collisionPadding={SUBMENU_COLLISION_PADDING}
        side={placement.side}
        sideOffset={placement.sideOffset}
      >
        <EffortSection {...props} nested={false} value={level} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
