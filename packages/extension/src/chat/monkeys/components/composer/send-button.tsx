import { ArrowUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
export function composerSendButtonClass({ canSend }: { canSend: boolean }) {
  return cn(
    "composer-control composer-control-icon composer-control-primary composer-send",
    !canSend && "composer-control-unavailable cursor-not-allowed",
  );
}
export function SendButton({
  canSend,
  onClick,
  label,
  testId,
}: {
  canSend: boolean;
  onClick: () => void;
  label: string;
  testId?: string;
}) {
  return (
    <Button
      aria-label={label}
      className={composerSendButtonClass({ canSend })}
      data-testid={testId}
      disabled={!canSend}
      onClick={onClick}
      type="button"
      variant="ghost"
    >
      <ArrowUpIcon className="size-4" />
    </Button>
  );
}
