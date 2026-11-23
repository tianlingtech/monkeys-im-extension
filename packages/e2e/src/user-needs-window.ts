import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

const exec = promisify(execFile);
const BoundsSchema = z.object({
  id: z.number(), width: z.number(), height: z.number(),
  x: z.number(), y: z.number(),
});

export async function readOwnWindowBounds(pid: number) {
  z.number().int().positive().parse(pid);
  const source = `import CoreGraphics
import Foundation
let windows = CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID)
  as? [[String: Any]] ?? []
let own = windows.filter {
  ($0[kCGWindowOwnerPID as String] as? Int) == ${pid}
}.compactMap { item -> [String: Int]? in
  guard let b = item[kCGWindowBounds as String] as? [String: Int],
    let id = item[kCGWindowNumber as String] as? Int,
    let w = b["Width"], let h = b["Height"],
    let x = b["X"], let y = b["Y"] else { return nil }
  return ["id": id, "width": w, "height": h, "x": x, "y": y]
}.sorted { $0["width"]! * $0["height"]! > $1["width"]! * $1["height"]! }
let data = try JSONSerialization.data(withJSONObject: own.first ?? [:])
print(String(data: data, encoding: .utf8)!)`;
  const result = await exec("swift", ["-e", source]);
  return BoundsSchema.parse(JSON.parse(result.stdout));
}
