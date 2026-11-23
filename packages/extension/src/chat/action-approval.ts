import { ApprovalDescriptionSchema, type ChatEvent } from "./protocol.js";
import { safeChatText, safeToolOutput } from "./privacy.js";

const KEYBOARD_BUTTONS = new Set([
  "Backspace", "Tab", "Enter", "Escape", "Space", "PageUp", "PageDown",
  "End", "Home", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown", "Delete",
  "Insert", "Shift", "Control", "Alt", "Meta", "CapsLock", "NumLock",
  "ScrollLock", "Pause", "PrintScreen", "ContextMenu",
]);

function reviewDetails(name: string, args: Record<string, unknown>) {
  const sanitized = safeToolOutput(args);
  if (name !== "mie_computer" || args.action !== "key") return sanitized;
  const button = args.key;
  if (typeof button !== "string" || !(KEYBOARD_BUTTONS.has(button) ||
    /^[ -~]$/.test(button) || /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(button))) {
    throw new Error("This keyboard button cannot be safely reviewed.");
  }
  const { key: _redacted, ...details } = sanitized;
  return { ...details, keyboardButton: button };
}

export class ActionApproval {
  private pending: { id: string; resolve: (allowed: boolean) => void } | undefined;

  constructor(private readonly emit: (event: ChatEvent) => void) {}

  async request(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    rawDescription?: string,
  ): Promise<void> {
    signal.throwIfAborted();
    if (this.pending) throw new Error("Another browser action is awaiting approval.");
    const parsedDescription = ApprovalDescriptionSchema.optional().parse(rawDescription);
    const description = parsedDescription === undefined ? undefined
      : safeChatText(parsedDescription).slice(0, 500);
    const id = crypto.randomUUID();
    const details = JSON.stringify(reviewDetails(name, args), null, 2);
    if (details.length > 8000) {
      throw new Error("Browser action is too large to review safely.");
    }
    const allowed = await new Promise<boolean>((resolve, reject) => {
      const finish = (value: boolean) => {
        signal.removeEventListener("abort", abort);
        this.pending = undefined;
        try {
          this.emit({ type: "approval_closed", id });
          resolve(value);
        } catch (error) {
          reject(error);
        }
      };
      const abort = () => finish(false);
      this.pending = { id, resolve: finish };
      signal.addEventListener("abort", abort, { once: true });
      try {
        this.emit({ type: "approval", id, name, details,
          ...(description ? { description } : {}) });
      } catch (error) {
        signal.removeEventListener("abort", abort);
        this.pending = undefined;
        reject(error);
      }
    });
    signal.throwIfAborted();
    if (!allowed) throw new Error("User denied this browser action. Do not retry it.");
  }

  respond(id: string, allowed: boolean): void {
    if (this.pending?.id !== id) return;
    this.pending.resolve(allowed);
  }
}
