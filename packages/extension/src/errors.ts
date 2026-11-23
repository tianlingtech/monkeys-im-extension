import type { ErrorCode } from "@mie/tool-defs/protocol";
import type { ScreenshotDiagnosticMetadata } from "@mie/tool-defs/schemas";

export class ToolError extends Error {
  public readonly data?: ScreenshotDiagnosticMetadata;
  public constructor(
    public readonly code: ErrorCode,
    message: string,
    options?: ErrorOptions & { data?: ScreenshotDiagnosticMetadata },
  ) {
    super(message, options);
    this.name = "ToolError";
    this.data = options?.data;
  }
}

const STALE_NODE =
  /Node is detached from document|No node (with|found for) given (backend )?id/i;

export function toToolError(error: unknown): ToolError {
  if (error instanceof ToolError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/No tab with id|tab was closed|Invalid tab ID/i.test(message)) {
    return new ToolError("TAB_GONE", "The target tab no longer exists.", {
      cause: error,
    });
  }
  if (STALE_NODE.test(message)) {
    return new ToolError("TOOL_ERROR", "The element ref is stale: the node was "
      + "removed or re-rendered. Run find or read_page again for a fresh ref.",
    { cause: error });
  }
  return new ToolError("TOOL_ERROR", message, { cause: error });
}
