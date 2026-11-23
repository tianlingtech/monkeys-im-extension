import { PaperclipIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
export function UploadButton({
  label,
  onClick,
  disabled,
  testId,
  icon = <PaperclipIcon className="size-3.5" />,
}: {
  label: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  testId?: string;
  icon?: ReactNode;
}) {
  return (
    <Button
      aria-label={label}
      className="composer-control composer-control-plus composer-control-muted"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      type="button"
      variant="ghost"
    >
      {icon}
    </Button>
  );
}
