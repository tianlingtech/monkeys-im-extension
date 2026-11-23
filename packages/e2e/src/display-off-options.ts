import { z } from "zod";

export function parseDisplayOptions(args: string[]) {
  z.array(z.union([
    z.literal("--user-approved-display-off-20s"),
    z.literal("--cover-target-window"),
    z.literal("--static-original-first"),
    z.string().regex(/^--capture-delay-ms=\d+$/),
  ])).parse(args);
  const delays=args.filter(arg=>arg.startsWith("--capture-delay-ms="));
  z.array(z.string()).max(1).parse(delays);
  return {
    captureDelayMs:z.coerce.number().int().min(500).max(10_000)
      .parse(delays[0]?.split("=")[1] ?? 500),
    coverTargetWindow:args.includes("--cover-target-window"),
    staticOriginalFirst:args.includes("--static-original-first"),
  };
}
