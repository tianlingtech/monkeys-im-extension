import { CircleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import {
  type PickerSurfaceStyle,
  SUBMENU_COLLISION_PADDING,
} from "@/components/model-picker/picker-surface";
import {
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { useHoverSubmenu } from "@/hooks/use-hover-submenu";
import { cn } from "@/lib/utils";
export function EffortSubmenu({
  label,
  value,
  style,
  children,
  locked,
}: {
  label: string;
  value: string;
  style: PickerSurfaceStyle;
  children: ReactNode;
  locked: boolean;
}) {
  const t = useTranslations("composer");
  const {
    open,
    onOpenChange,
    pointerProps,
    triggerProps,
    triggerRef,
    sideOffset,
    alignOffset,
    contentRef,
  } = useHoverSubmenu(style.detailed);
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub onOpenChange={onOpenChange} open={open}>
        <DropdownMenuSubTrigger
          {...triggerProps}
          className={cn(style.row, style.detailed && "gap-2 pr-2")}
          ref={triggerRef}
        >
          <span className={cn(style.detailed && "flex-1 truncate")}>{label}</span>
          {locked ? (
            <CircleAlertIcon
              aria-label={t("staleMembershipTier")}
              className="size-4 shrink-0 text-amber-500"
              data-testid="picker-effort-warning"
              role="img"
            />
          ) : null}
          {style.detailed && value ? (
            <span className="shrink-0 text-[12px] text-muted-foreground">{value}</span>
          ) : null}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent
          {...pointerProps}
          alignOffset={alignOffset}
          className={cn(
            style.submenu,
            style.detailed && "w-max min-w-56 max-w-[calc(100vw-2rem)]",
          )}
          collisionPadding={SUBMENU_COLLISION_PADDING}
          ref={contentRef}
          sideOffset={sideOffset}
        >
          {children}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  );
}
