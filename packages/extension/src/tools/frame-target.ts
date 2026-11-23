import { CDP_VERSION } from "../debugger.js";
import {
  frameCleanupError, isMissingFrameResource, targetIsGone,
} from "./frame-cleanup.js";

const targetWork = new Map<string, Promise<void>>();

export async function withFrameTarget<T>(
  targetId: string,
  work: (target: chrome.debugger.Debuggee) => Promise<T>,
): Promise<T> {
  const previous = targetWork.get(targetId) ?? Promise.resolve();
  const result = previous.then(() => readOwnedTarget(targetId, work));
  const settled = result.then(() => undefined, () => undefined);
  targetWork.set(targetId, settled);
  try {
    return await result;
  } finally {
    if (targetWork.get(targetId) === settled) targetWork.delete(targetId);
  }
}

async function readOwnedTarget<T>(
  targetId: string,
  work: (target: chrome.debugger.Debuggee) => Promise<T>,
): Promise<T> {
  const target = { targetId };
  await chrome.debugger.attach(target, CDP_VERSION);
  let readError: unknown;
  try {
    return await work(target);
  } catch (error) {
    readError = error;
    throw error;
  } finally {
    try {
      await chrome.debugger.detach(target);
    } catch (error) {
      const errors = readError === undefined ? [error] : [readError, error];
      let gone = false;
      try {
        gone = isMissingFrameResource(error) && await targetIsGone(target);
      } catch (verificationError) {
        throw frameCleanupError("Frame target cleanup verification failed",
          [...errors, verificationError]);
      }
      if (!gone) throw frameCleanupError("Frame target cleanup failed", errors);
    }
  }
}
