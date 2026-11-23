import { z } from "zod";

const PlatformSchema = z.object({ os: z.string().min(1) });

export async function keyEditingCommands(
  key: string, modifiers: readonly string[] | undefined,
): Promise<string[]> {
  if (key.toLowerCase() !== "a" || modifiers?.length !== 1
    || modifiers[0] !== "Meta") return [];
  const platform = PlatformSchema.parse(await chrome.runtime.getPlatformInfo());
  return platform.os === "mac" ? ["selectAll"] : [];
}
