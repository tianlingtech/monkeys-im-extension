import { z } from "zod";

import { debuggerManager } from "../debugger.js";

const BoxModelSchema = z.object({
  model: z.object({ border: z.array(z.number()).length(8) }),
});

// Returns [x, y, width, height] in viewport CSS pixels, or undefined without layout.
export async function nodeBox(
  tabId: number, backendNodeId: number,
): Promise<number[] | undefined> {
  let raw: unknown;
  try {
    raw = await debuggerManager.send<unknown>(tabId, "DOM.getBoxModel", {
      backendNodeId,
    });
  } catch (error) {
    if (/box model/i.test(String(error))) return undefined;
    throw error;
  }
  const { border } = BoxModelSchema.parse(raw).model;
  const xs = [border[0]!, border[2]!, border[4]!, border[6]!];
  const ys = [border[1]!, border[3]!, border[5]!, border[7]!];
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return [left, top, Math.max(...xs) - left, Math.max(...ys) - top]
    .map((value) => Math.round(value));
}
