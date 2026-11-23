import { z } from "zod";

export const FRAME_LIMIT = 32;
export const DOM_NODE_LIMIT = 50_000;
const FrameIdSchema = z.string().min(1).max(256);
export const FrameTreeSchema = z.object({ frameTree: z.object({ frame: z.object({
  id: FrameIdSchema, url: z.string(), parentId: FrameIdSchema.optional(),
}) }) });
const NodeSchema = z.object({
  nodeName: z.string(), frameId: FrameIdSchema.optional(),
  documentURL: z.string().optional(),
  attributes: z.array(z.string()).optional(),
  children: z.array(z.unknown()).optional(),
  shadowRoots: z.array(z.unknown()).optional(),
  contentDocument: z.unknown().optional(),
});
export const DocumentSchema = z.object({ root: z.unknown() });

export interface FrameDescription {
  frameId: string;
  parentFrameId: string | null;
  url: string;
  remote: boolean;
}

export function discoverFrames(
  root: unknown,
  main: FrameDescription,
  nodeLimit: number,
): { frames: FrameDescription[]; visited: number; truncated: boolean } {
  const frames = [main];
  const stack = [{ raw: root, parent: main }];
  let visited = 0;
  let clipped = false;
  while (stack.length > 0 && visited < nodeLimit) {
    const { raw, parent } = stack.pop()!;
    const node = NodeSchema.parse(raw);
    visited += 1;
    const children = [...(node.children ?? []), ...(node.shadowRoots ?? [])];
    const remaining = Math.max(0, nodeLimit - visited - stack.length);
    const kept = children.slice(0, remaining);
    clipped ||= kept.length < children.length;
    for (const child of kept.reverse()) stack.push({ raw: child, parent });
    if (!/^(iframe|frame)$/i.test(node.nodeName) || !node.frameId) continue;
    const child = node.contentDocument === undefined
      ? undefined : NodeSchema.parse(node.contentDocument);
    const frame: FrameDescription = {
      frameId: node.frameId, parentFrameId: parent.frameId,
      url: child?.documentURL ?? frameUrl(node.attributes ?? [], parent.url),
      remote: child === undefined,
    };
    frames.push(frame);
    if (child) stack.push({ raw: node.contentDocument, parent: frame });
  }
  return { frames, visited, truncated: clipped || stack.length > 0 };
}

function frameUrl(attributes: string[], parentUrl: string): string {
  const index = attributes.indexOf("src");
  if (index === -1) return "about:blank";
  try {
    return new URL(attributes[index + 1] ?? "", parentUrl).href;
  } catch {
    return attributes[index + 1] ?? "";
  }
}
