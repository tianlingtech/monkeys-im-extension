import type { z } from "zod";
import type { InputFileMetadataSchema } from "@mie/tool-defs/schemas";
import type { FileStateSchema, inputState, matchesFiles } from "./file-input-state.js";

type FileState = z.infer<typeof FileStateSchema>;
type Metadata = z.infer<typeof InputFileMetadataSchema>;

export function observeFileInput(
  this: HTMLInputElement, limit: number, lifetime: number, expected: Metadata[],
  read: typeof inputState, matches: typeof matchesFiles,
) {
  const input = this;
  const ownerWindow = input.ownerDocument.defaultView;
  if (!ownerWindow) throw new Error("File input window is unavailable.");
  const targets = [ownerWindow, input.getRootNode()];
  let matched: FileState | null = null;
  let observationError: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onEvent = (event: Event) => {
    if (matched || !event.isTrusted || !event.composedPath().includes(input)) return;
    try {
      const state = read.call(input, false, limit, false);
      if (!("error" in state) && matches(state, expected)) matched = state;
    } catch {
      observationError = "Unable to inspect file metadata during the trusted event.";
    }
  };
  const dispose = () => {
    for (const target of targets) {
      target.removeEventListener("input", onEvent, true);
      target.removeEventListener("change", onEvent, true);
    }
    clearTimeout(timer);
  };
  try {
    for (const target of targets) {
      target.addEventListener("input", onEvent, { capture: true, passive: true });
      target.addEventListener("change", onEvent, { capture: true, passive: true });
    }
    timer = setTimeout(dispose, lifetime);
  } catch (error) {
    dispose();
    throw error;
  }
  return { dispose, finish: () => {
    dispose();
    return { matched, observationError, connected: input.isConnected,
      current: read.call(input, false, limit, false) };
  } };
}
