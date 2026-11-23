import { z } from "zod";

const TargetSchema = z.object({ id: z.string(), tabId: z.number().optional() });

export function isMissingFrameResource(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return [/Cannot find context/i, /Cannot find object/i, /Could not find object/i,
    /Target closed/i, /No target with given/i, /Detached from target/i,
    /not attached/i, /No tab with id/i].some((pattern) => pattern.test(message));
}

export async function targetIsGone(target: chrome.debugger.Debuggee): Promise<boolean> {
  const targets = z.array(TargetSchema).parse(await chrome.debugger.getTargets());
  return !targets.some((item) => target.targetId !== undefined
    ? item.id === target.targetId : item.tabId === target.tabId);
}

export function frameCleanupError(label: string, errors: unknown[]): AggregateError {
  const details = errors.map((cause) =>
    (cause instanceof Error ? cause.message : String(cause)).slice(0, 400));
  return new AggregateError(errors, `${label}: ${details.join("; ")}`);
}
