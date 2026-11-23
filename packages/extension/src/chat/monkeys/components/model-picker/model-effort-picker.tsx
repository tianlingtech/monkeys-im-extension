"use client";
import { ChevronDownIcon, CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  type RefObject,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { usePricingDialog } from "@/components/membership/pricing-dialog-provider";
import {
  EffortSection,
  StandaloneEffortPicker,
} from "@/components/model-picker/effort-controls";
import {
  type PickerAnnotations,
  PickerAnnotationsContext,
  RowNote,
  usePickerAnnotations,
} from "@/components/model-picker/picker-annotations";
import {
  DefaultBadge,
  lockedTier,
  type PickerBadgeKind,
  PickerMarkBadges,
  pickerMarkKinds,
  pickerRowBadge,
  TierLock,
} from "@/components/model-picker/picker-labels";
import type { PickerPlacement } from "@/components/model-picker/picker-placement";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { type HoverSubmenuState, useHoverSubmenu } from "@/hooks/use-hover-submenu";
import { useModelFavorites } from "@/hooks/use-model-favorites";
import { usePickerPlacement } from "@/hooks/use-picker-placement";
import { usePickerPointerGuard } from "@/hooks/use-picker-pointer-guard";
import { usePickerTriggerFocus } from "@/hooks/use-picker-trigger-focus";
import { useHoverPicker } from "@/hooks/use-hover-picker";
import { libraryModels } from "@/lib/chat/model-library";
import { modelPickerName } from "@/lib/chat/model-short-name";
import { commitUnlockedPickerSelection } from "@/lib/chat/picker-selection";
import { type PickerTiering, splitPickerModels } from "@/lib/chat/tiered-models";
import type { MembershipTier, PaidMembershipTier } from "@/lib/membership/shared";
import { cn } from "@/lib/utils";
import type { ComposerModelOption } from "./agent-model-select";
import {
  PICKER_SURFACES,
  type PickerSurface,
  type PickerSurfaceStyle,
  SUBMENU_COLLISION_PADDING,
} from "./picker-surface";
const NO_ANNOTATIONS: PickerAnnotations = {};
export type ModelEffortPickerProps = {
  options: ComposerModelOption[];
  value: string;
  onModelChange?: (model: string) => void;
  modelSelectable?: boolean;
  defaultModelId?: string;
  suggestedModelId?: string | null;
  pickerTiering?: PickerTiering;
  effortLevels?: string[];
  effortValue?: string;
  effortMembershipTiers?: Record<string, MembershipTier>;
  defaultEffort?: string | null;
  onEffortChange?: (effort: string) => void;
  triggerClassName?: string;
  surface?: PickerSurface;
  triggerContent?: ReactNode;
  placeholder?: string;
  attention?: boolean;
  modelLockWarning?: boolean;
  viewerMembershipTier?: MembershipTier;
  annotations?: PickerAnnotations;
  closeSignal?: number;
};
function PickerTrigger({
  label,
  effortLevel,
  showEffort,
  attention,
  locked,
  className,
  triggerRef,
  onPointerDown,
}: {
  triggerRef: RefObject<HTMLButtonElement>;
  onPointerDown: (event: PointerEvent) => void;
  label: ReactNode;
  effortLevel: string | null;
  showEffort: boolean;
  attention: boolean;
  locked: boolean;
  className?: string;
}) {
  const t = useTranslations("composer");
  const effortT = useTranslations("composer.effort");
  const focus = usePickerTriggerFocus();
  return (
    <DropdownMenuTrigger asChild>
      <button
        {...focus}
        className={cn(
          "composer-control composer-control-model group max-w-[220px]",
          attention
            ? "animate-pulse border-amber-500 text-amber-600 dark:text-amber-400"
            : undefined,
          className,
        )}
        data-attention={attention}
        data-testid="model-selector"
        ref={triggerRef}
        onPointerDown={onPointerDown}
        type="button"
      >
        {locked ? (
          <CircleAlertIcon
            aria-label={t("staleMembershipTier")}
            className="size-4 shrink-0 text-amber-500"
            data-testid="picker-model-warning"
            role="img"
          />
        ) : null}
        <span className="truncate">{label}</span>
        {showEffort ? (
          <span className="shrink-0 text-muted-foreground">
            {"· "}
            {effortLevel
              ? effortT("level", { level: effortLevel })
              : effortT("modelDefault")}
          </span>
        ) : null}
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]:rotate-180" />
      </button>
    </DropdownMenuTrigger>
  );
}
function ModelRow({
  model,
  badge,
  style,
  tier,
  note,
  marks,
}: {
  model: ComposerModelOption;
  badge?: string;
  style: PickerSurfaceStyle;
  tier: PaidMembershipTier | null;
  note?: string;
  marks: PickerBadgeKind[];
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      <span
        className={cn(
          "min-w-0 flex-1 whitespace-normal wrap-anywhere",
          style.detailed && "font-medium",
        )}
      >
        {modelPickerName(model.name)}
      </span>
      {badge ? <DefaultBadge label={badge} /> : null}
      <PickerMarkBadges kinds={marks} />
      {tier ? <TierLock tier={tier} /> : null}
      <RowNote text={note} />
    </span>
  );
}
type ModelItemsProps = {
  models: ComposerModelOption[];
  value: string;
  defaultModelId?: string;
  userDefaultModelId?: string;
  suggestedModelId?: string | null;
  style: PickerSurfaceStyle;
  onModelChange?: (model: string) => void;
  viewerMembershipTier: MembershipTier;
  onLocked: (tier: PaidMembershipTier) => void;
};
function ModelRadioItems({
  models,
  value,
  defaultModelId,
  userDefaultModelId,
  suggestedModelId,
  style,
  onModelChange,
  viewerMembershipTier,
  onLocked,
}: ModelItemsProps) {
  const t = useTranslations("composer");
  const annotations = usePickerAnnotations();
  return (
    <DropdownMenuRadioGroup
      onValueChange={(modelId) => {
        const model = models.find((candidate) => candidate.id === modelId);
        if (!onModelChange) {
          return;
        }
        commitUnlockedPickerSelection({
          locked: Boolean(
            lockedTier(viewerMembershipTier, model?.requiredMembershipTier),
          ),
          onChange: onModelChange,
          value: modelId,
        });
      }}
      value={value}
    >
      {models.map((model) => {
        const tier = lockedTier(viewerMembershipTier, model.requiredMembershipTier);
        const rowBadge = pickerRowBadge({
          modelId: model.id,
          mark: model.pickerMark,
          suggestedModelId,
          userDefaultModelId,
          defaultModelId,
        });
        return (
          <DropdownMenuRadioItem
            key={model.id}
            className={cn(style.row, style.modelRow)}
            disabled={model.id !== value && annotations.modelDisabled?.(model.id)}
            onSelect={(event) => {
              if (tier) {
                event.preventDefault();
                onLocked(tier);
              }
            }}
            value={model.id}
          >
            <ModelRow
              badge={
                style.detailed && rowBadge === "default" ? t("defaultBadge") : undefined
              }
              marks={pickerMarkKinds(rowBadge)}
              model={model}
              note={annotations.modelNote?.(model.id)}
              style={style}
              tier={tier}
            />
          </DropdownMenuRadioItem>
        );
      })}
    </DropdownMenuRadioGroup>
  );
}
function ModelList(props: ModelItemsProps) {
  const t = useTranslations("composer");
  const current = props.models.filter((model) => model.id === props.value);
  const remaining = props.models.filter((model) => model.id !== props.value);
  return (
    <>
      <DropdownMenuLabel className={cn(props.style.label, "shrink-0")}>
        {t("modelPlaceholder")}
      </DropdownMenuLabel>
      <div className="shrink-0" data-testid="picker-current-model">
        <ModelRadioItems {...props} models={current} />
      </div>
      <div
        className="min-h-0 overflow-y-auto overscroll-contain"
        data-testid="picker-model-scroll"
      >
        <ModelRadioItems {...props} models={remaining} />
      </div>
    </>
  );
}
function MoreModelsSubmenu(
  props: ModelItemsProps & {
    favorites?: boolean;
    state: HoverSubmenuState;
  },
) {
  const t = useTranslations("modelPicker");
  const {
    open,
    onOpenChange,
    pointerProps,
    triggerProps,
    triggerRef,
    sideOffset,
    alignOffset,
    contentRef,
  } = useHoverSubmenu(props.style.detailed, props.state);
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub onOpenChange={onOpenChange} open={open}>
        <DropdownMenuSubTrigger
          {...triggerProps}
          className={cn(props.style.row, props.style.detailed && "gap-2 pr-2")}
          data-testid={props.favorites ? "llm-saved-models" : "llm-more-models"}
          ref={triggerRef}
        >
          <span className={cn(props.style.detailed && "flex-1 truncate")}>
            {t(props.favorites ? "favoriteModels" : "moreModelsFlyout")}
          </span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent
          {...pointerProps}
          alignOffset={alignOffset}
          className={cn(
            props.style.submenu,
            props.style.detailed &&
              "w-max min-w-[min(14rem,calc(100vw-2rem))] max-w-[min(20rem,calc(100vw-2rem))]",
          )}
          collisionPadding={SUBMENU_COLLISION_PADDING}
          data-testid={props.favorites ? "llm-saved-submenu" : "llm-more-submenu"}
          ref={contentRef}
          sideOffset={sideOffset}
        >
          <DropdownMenuLabel className={props.style.label}>
            {t(props.favorites ? "favoriteModels" : "moreModelsFlyout")}
          </DropdownMenuLabel>
          <ModelRadioItems {...props} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  );
}
type PickerMenuProps = Pick<
  ModelEffortPickerProps,
  | "defaultEffort"
  | "defaultModelId"
  | "suggestedModelId"
  | "pickerTiering"
  | "effortLevels"
  | "effortMembershipTiers"
  | "modelSelectable"
  | "onEffortChange"
  | "onModelChange"
  | "value"
  | "viewerMembershipTier"
> & {
  effortValue: string;
  style: PickerSurfaceStyle;
  head: ComposerModelOption[];
  tail: ComposerModelOption[];
  saved: ComposerModelOption[];
  separateEffort: boolean;
  onAutoFocus: (event: Event) => void;
  placement: PickerPlacement;
  onLocked: (tier: PaidMembershipTier) => void;
  submenuState: (id: string) => HoverSubmenuState;
};
function PickerEffortSection({
  props,
  selected,
}: {
  props: PickerMenuProps;
  selected?: ComposerModelOption;
}) {
  const modelSelectable = props.modelSelectable ?? true;
  const canPickEffort =
    (props.effortLevels?.length ?? 0) > 0 && Boolean(props.onEffortChange);
  const showEffort = canPickEffort || Boolean(modelSelectable && !props.effortValue);
  if (!showEffort) {
    return null;
  }
  return (
    <EffortSection
      defaultLevel={props.defaultEffort}
      effortMembershipTiers={
        props.effortMembershipTiers ?? selected?.effortMembershipTiers
      }
      levels={canPickEffort ? (props.effortLevels ?? []) : []}
      nested={modelSelectable}
      onChange={(effort) => props.onEffortChange?.(effort)}
      onLocked={props.onLocked}
      style={props.style}
      value={props.effortValue}
      viewerMembershipTier={props.viewerMembershipTier ?? "free"}
    />
  );
}
function PickerMenu(props: PickerMenuProps) {
  const modelSelectable = props.modelSelectable ?? true;
  const pointerGuard = usePickerPointerGuard(props.placement.sideOffset < 0);
  const levelProps = {
    defaultModelId: props.pickerTiering?.userDefaultId
      ? props.pickerTiering.defaultId
      : props.defaultModelId,
    userDefaultModelId:
      props.pickerTiering?.userDefaultId ?? props.pickerTiering?.userDefaultLockedId,
    suggestedModelId: props.suggestedModelId,
    onLocked: props.onLocked,
    onModelChange: props.onModelChange,
    style: props.style,
    value: props.value,
    viewerMembershipTier: props.viewerMembershipTier ?? "free",
  };
  const selected = [...props.head, ...props.tail].find(
    (model) => model.id === props.value,
  );
  return (
    <DropdownMenuContent
      {...pointerGuard}
      align="end"
      className={cn(
        props.style.content,
        modelSelectable ? "flex flex-col overflow-y-hidden!" : "overflow-y-auto",
      )}
      collisionPadding={SUBMENU_COLLISION_PADDING}
      onOpenAutoFocus={(event) => {
        pointerGuard.onOpenAutoFocus();
        props.onAutoFocus(event);
      }}
      onCloseAutoFocus={props.onAutoFocus}
      side={props.placement.side}
      sideOffset={props.placement.sideOffset}
    >
      {modelSelectable ? <ModelList {...levelProps} models={props.head} /> : null}
      <div
        className={modelSelectable ? "shrink-0" : undefined}
        data-testid="picker-menu-actions"
      >
        {props.separateEffort ? null : (
          <PickerEffortSection props={props} selected={selected} />
        )}
        {modelSelectable && props.tail.length > 0 ? (
          <MoreModelsSubmenu
            {...levelProps}
            models={props.tail}
            state={props.submenuState("more")}
          />
        ) : null}
        {modelSelectable && props.saved.length > 0 ? (
          <MoreModelsSubmenu
            {...levelProps}
            defaultModelId={undefined}
            favorites
            models={props.saved}
            state={props.submenuState("saved")}
          />
        ) : null}
      </div>
    </DropdownMenuContent>
  );
}
export function ModelEffortPicker({
  options,
  value,
  effortValue = "",
  triggerClassName,
  surface = "composer",
  triggerContent,
  placeholder,
  attention = false,
  modelLockWarning = true,
  pickerTiering,
  annotations = NO_ANNOTATIONS,
  closeSignal,
  ...menu
}: ModelEffortPickerProps) {
  const { open } = usePricingDialog();
  const separateEffort = surface !== "chip";
  const [effortOpen, setEffortOpen] = useState(false);
  const style = PICKER_SURFACES[surface];
  const favorites = useModelFavorites();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const catalog = libraryModels(options);
  const visibleOptions = options.filter((model) => !model.audienceHidden);
  const liveSplit = splitPickerModels(visibleOptions, {
    defaultId: menu.defaultModelId,
    suggestedId: menu.suggestedModelId,
    tiering: pickerTiering,
    viewerMembershipTier: menu.viewerMembershipTier,
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
  const submenuState = (id: string): HoverSubmenuState => ({
    open: activeSubmenu === id,
    onOpenChange: (next) =>
      setActiveSubmenu((current) => (next ? id : current === id ? null : current)),
  });
  const placement = usePickerPlacement(triggerRef, menuOpen, style.side);
  useEffect(() => {
    if (closeSignal !== undefined) {
      setMenuOpen(false);
      setEffortOpen(false);
    }
  }, [closeSignal]);
  const [frozenSplit, setFrozenSplit] = useState(liveSplit);
  const split = menuOpen ? frozenSplit : liveSplit;
  const visibleIds = new Set(visibleOptions.map((model) => model.id));
  const head = split.head.filter((model) => visibleIds.has(model.id));
  const tail = split.tail.filter((model) => visibleIds.has(model.id));
  const saved = favorites.ids.flatMap((id) => {
    const model = catalog.find((candidate) => candidate.id === id);
    return model ? [model] : [];
  });
  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen === menuOpen) return;
    setActiveSubmenu(null);
    if (nextOpen) {
      setEffortOpen(false);
      setFrozenSplit(liveSplit);
    }
    setMenuOpen(nextOpen);
  };
  const hover = useHoverPicker(menuOpen, handleOpenChange, triggerRef);
  const selected = options.find((option) => option.id === value);
  const modelLocked = Boolean(
    lockedTier(menu.viewerMembershipTier ?? "free", selected?.requiredMembershipTier),
  );
  return (
    <PickerAnnotationsContext.Provider value={annotations}>
      <div
        {...hover.pointerProps}
        className="flex min-w-0 max-w-full items-center justify-end gap-1.5"
      >
        {separateEffort && menu.modelSelectable === false ? (
          <span className="truncate px-2 text-[12px]" data-model-static="">
            {triggerContent ??
              (selected ? modelPickerName(selected.name) : (placeholder ?? value))}
          </span>
        ) : (
          <DropdownMenu modal={false} onOpenChange={hover.onOpenChange} open={menuOpen}>
            <PickerTrigger
              attention={attention}
              className={triggerClassName}
              effortLevel={effortValue || null}
              label={
                triggerContent ??
                (selected ? modelPickerName(selected.name) : (placeholder ?? value))
              }
              locked={modelLockWarning && modelLocked}
              showEffort={!separateEffort}
              triggerRef={triggerRef}
              onPointerDown={hover.onTriggerPointerDown}
            />
            <PickerMenu
              {...menu}
              effortValue={effortValue}
              head={
                selected && catalog.some((model) => model.id === value)
                  ? [selected, ...head.filter((model) => model.id !== value)]
                  : head
              }
              onAutoFocus={hover.onAutoFocus}
              onLocked={(tier) => open({ highlightTier: tier })}
              pickerTiering={pickerTiering}
              placement={placement}
              saved={saved}
              separateEffort={separateEffort}
              style={style}
              submenuState={submenuState}
              tail={tail.filter((model) => model.id !== value)}
              value={value}
            />
          </DropdownMenu>
        )}
        {separateEffort && (menu.effortLevels?.length || effortValue) ? (
          <StandaloneEffortPicker
            defaultLevel={menu.defaultEffort}
            effortMembershipTiers={
              menu.effortMembershipTiers ?? selected?.effortMembershipTiers
            }
            levels={menu.effortLevels ?? []}
            modelLocked={modelLocked}
            onChange={(effort) => menu.onEffortChange?.(effort)}
            onLocked={(tier) => open({ highlightTier: tier })}
            onOpenChange={(nextOpen) => {
              if (nextOpen) {
                setMenuOpen(false);
              }
              setEffortOpen(nextOpen);
            }}
            open={effortOpen}
            readOnly={!menu.effortLevels?.length || !menu.onEffortChange}
            style={style}
            value={effortValue}
            viewerMembershipTier={menu.viewerMembershipTier ?? "free"}
          />
        ) : null}
      </div>
    </PickerAnnotationsContext.Provider>
  );
}
