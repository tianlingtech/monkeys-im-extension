import { z } from "zod";
import { ToolError } from "../errors.js";

const QuadsSchema = z.object({
  quads: z.array(z.array(z.number().finite()).length(8)),
});

export function contentQuadPoints(
  raw: unknown, viewport: { width: number; height: number },
): { x: number; y: number }[] {
  const { quads } = QuadsSchema.parse(raw);
  const points = quads.filter((value) => {
    const cross = (index: number, next: number) =>
      value[index]! * value[next + 1]! - value[next]! * value[index + 1]!;
    return Math.abs(cross(0, 2) + cross(2, 4) + cross(4, 6) + cross(6, 0)) > 0;
  }).map((quad) => ({
    x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4,
    y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4,
  }));
  const visible = points.filter(({ x, y }) => x >= 0 && y >= 0
    && x < viewport.width && y < viewport.height);
  if (!visible.length) throw new ToolError("TOOL_ERROR",
    "Target has no content quad center inside the viewport.");
  return visible;
}
