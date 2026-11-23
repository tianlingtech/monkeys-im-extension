import { z } from "zod";

import { debuggerManager } from "../debugger.js";
import { type FeedbackCommand, runFeedbackCommand } from "./visual-feedback-page.js";

interface Point { x: number; y: number }

const FeedbackResultSchema = z.object({
  result: z.object({ value: z.number().nonnegative() }),
});
const ExceptionSchema = z.object({ exceptionDetails: z.unknown() });

async function runFeedback(tabId: number, command: FeedbackCommand): Promise<number> {
  try {
    const raw = await debuggerManager.send<unknown>(tabId, "Runtime.evaluate", {
      expression: `(${runFeedbackCommand.toString()})(${JSON.stringify(command)})`,
      returnByValue: true,
    });
    const exception = ExceptionSchema.safeParse(raw);
    if (exception.success && exception.data.exceptionDetails !== undefined) {
      console.warn("Visual feedback evaluation failed.", exception.data.exceptionDetails);
      return 0;
    }
    const parsed = FeedbackResultSchema.safeParse(raw);
    if (!parsed.success) {
      console.warn("Visual feedback returned an unexpected result.", raw);
      return 0;
    }
    return parsed.data.result.value;
  } catch (error) {
    console.warn("Visual feedback failed.", error);
    return 0;
  }
}

export async function setOperationActivity(
  tabId: number, busyUntil: number, recentUntil: number, revision: number,
): Promise<void> {
  await runFeedback(tabId, { kind: "operation", busyUntil, recentUntil, revision });
}

export async function showPointer(tabId: number, point: Point): Promise<void> {
  const duration = await runFeedback(tabId, { kind: "move", x: point.x, y: point.y });
  if (duration > 0) await new Promise((resolve) => setTimeout(resolve, duration));
}

export async function showPress(tabId: number, point: Point): Promise<void> {
  await runFeedback(tabId, { kind: "press", x: point.x, y: point.y });
}

export async function showActivity(tabId: number): Promise<void> {
  await runFeedback(tabId, { kind: "activity" });
}

export async function withFeedbackHidden<T>(
  tabId: number, action: () => Promise<T>,
): Promise<T> {
  await runFeedback(tabId, { kind: "visibility", hidden: true });
  try {
    return await action();
  } finally {
    await runFeedback(tabId, { kind: "visibility", hidden: false });
  }
}
