import { dispatchClicks } from "./mouse-gestures.js";
import { z } from "zod";

import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { hitAttributes } from "./hit-attributes.js";
import { contentQuadPoints } from "./content-quad.js";
import {
  assertFrameNode, withFrameNode, withFrameScope,
  type FrameScope,
} from "./frame-scope.js";
import { withFrameReference } from "./frame-references.js";
import { showPointer, showPress } from "./visual-feedback.js";

import { withElement, type ElementInput } from "./element-inspection.js";

const BoxSchema = z.object({ model: z.object({
  content: z.array(z.number().finite()).length(8),
}) });
const ViewportSchema = z.object({ result: z.object({ value: z.object({
  width: z.number().positive(), height: z.number().positive(),
  scrollX: z.number().finite().default(0), scrollY: z.number().finite().default(0),
}) }) });
const HitSchema = z.object({ backendNodeId: z.number().int().positive(),
  frameId: z.string().optional() });
const NodeSchema = z.object({ node: z.object({ nodeName: z.string(),
  attributes: z.array(z.string()).optional() }) });
const ContainsSchema = z.object({ result: z.object({ value: z.boolean() }) });
interface Point { x: number; y: number }
class ObstructedTargetError extends ToolError {
  constructor() {
    super("TOOL_ERROR", "Frame click target is obscured or outside the viewport.");
  }
}

function obstructed(): never {
  throw new ObstructedTargetError();
}

export function mapFramePoint(
  point: Point, quad: number[], width: number, height: number,
): Point {
  if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) {
    obstructed();
  }
  const [x0, y0, x1, y1, x2, y2, x3, y3] = quad as
    [number, number, number, number, number, number, number, number];
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  const determinant = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(determinant) < 1e-6) obstructed();
  const g = (sx * dy2 - dx2 * sy) / determinant;
  const h = (dx1 * sy - sx * dy1) / determinant;
  const u = point.x / width;
  const v = point.y / height;
  const denominator = g * u + h * v + 1;
  const x = ((x1 - x0 + g * x1) * u +
    (x3 - x0 + h * x3) * v + x0) / denominator;
  const y = ((y1 - y0 + g * y1) * u +
    (y3 - y0 + h * y3) * v + y0) / denominator;
  if (!Number.isFinite(x) || !Number.isFinite(y)
    || Math.abs(denominator) < 1e-6) obstructed();
  return { x, y };
}

async function viewport(target: chrome.debugger.Debuggee) {
  return ViewportSchema.parse(await debuggerManager.command(
    target, "Runtime.evaluate", {
      expression: "({ width: innerWidth, height: innerHeight, scrollX, scrollY })",
      returnByValue: true,
    },
  )).result.value;
}

async function targetPoint(
  scope: FrameScope, objectId: string, backendNodeId: number,
): Promise<Point> {
  for (const owner of scope.owners) {
    await debuggerManager.command(owner.parentTarget,
      "DOM.scrollIntoViewIfNeeded", { backendNodeId: owner.backendNodeId });
  }
  await debuggerManager.command(scope.target,
    "DOM.scrollIntoViewIfNeeded", { objectId });
  await assertFrameNode(scope, objectId);
  const points = contentQuadPoints(await debuggerManager.command(
    scope.target, "DOM.getContentQuads", { objectId },
  ), await viewport(scope.target));
  for (const point of points) {
    try {
      await leafHit(scope, point, objectId, backendNodeId);
      await rootPoint(scope, point);
      return point;
    } catch (error) {
      if (!(error instanceof ObstructedTargetError)) throw error;
    }
  }
  return obstructed();
}

async function hitAt(target: chrome.debugger.Debuggee, point: Point) {
  const dimensions = await viewport(target);
  return HitSchema.parse(await debuggerManager.command(
    target, "DOM.getNodeForLocation", { x: Math.round(point.x + dimensions.scrollX),
      y: Math.round(point.y + dimensions.scrollY) },
  ));
}

async function leafHit(
  scope: FrameScope, point: Point, objectId: string, backendNodeId: number,
) {
  const hit = await hitAt(scope.target, point);
  if (hit.frameId !== undefined && hit.frameId !== scope.frameId) obstructed();
  if (hit.backendNodeId !== backendNodeId) {
    await withFrameNode(scope, hit.backendNodeId, async (hitObjectId) => {
      const result = ContainsSchema.parse(await debuggerManager.command(
        scope.target, "Runtime.callFunctionOn", { objectId,
          functionDeclaration: containsHit.toString(),
          arguments: [{ objectId: hitObjectId }], returnByValue: true },
      ));
      if (!result.result.value) obstructed();
    });
  }
  const { node } = NodeSchema.parse(await debuggerManager.command(
    scope.target, "DOM.describeNode", { backendNodeId: hit.backendNodeId },
  ));
  return { backendNodeId: hit.backendNodeId, frameId: scope.frameId,
    nodeName: node.nodeName, ...hitAttributes(node.attributes),
    obscured: false };
}

function containsHit(this: Node, hit: Node | { element: Node }): boolean {
  // A pseudo-element hit resolves to a CSSPseudoElement, which is not a Node.
  let candidate: Node | undefined = "element" in hit ? hit.element : hit;
  while (candidate) {
    if (candidate === this || this.contains(candidate)) return true;
    const root = candidate.getRootNode();
    candidate = root instanceof ShadowRoot ? root.host : undefined;
  }
  return false;
}

async function rootPoint(scope: FrameScope, local: Point): Promise<Point> {
  let point = local;
  const allowedFrames = new Set([scope.frameId]);
  for (const owner of [...scope.owners].reverse()) {
    const dimensions = await viewport(owner.childTarget);
    const { content } = BoxSchema.parse(await debuggerManager.command(
      owner.parentTarget, "DOM.getBoxModel", {
        backendNodeId: owner.backendNodeId,
      },
    )).model;
    point = mapFramePoint(point, content, dimensions.width, dimensions.height);
    allowedFrames.add(owner.frameId);
    const hit = await hitAt(owner.parentTarget, point);
    if (hit.backendNodeId !== owner.backendNodeId
      && (!hit.frameId || !allowedFrames.has(hit.frameId))) obstructed();
  }
  const dimensions = await viewport({ tabId: scope.tabId });
  if (point.x < 0 || point.y < 0 || point.x >= dimensions.width
    || point.y >= dimensions.height) obstructed();
  return point;
}

export async function clickFrameNode(
  tabId: number, frameId: string, backendNodeId: number, clickCount = 1,
): Promise<Record<string, unknown>> {
  return await withFrameScope(tabId, frameId, async (scope) =>
    await withFrameReference(scope, backendNodeId, async (objectId, nativeId) => {
      const local = await targetPoint(scope, objectId, nativeId);
      const hit = await leafHit(scope, local, objectId, nativeId);
      const point = await rootPoint(scope, local);
      await assertFrameNode(scope, objectId);
      await dispatchClick(scope, objectId, nativeId, point, clickCount);
      return { ...point, frameId, hit };
    }));
}

async function dispatchClick(
  scope: FrameScope, objectId: string, backendNodeId: number, point: Point,
  clickCount: number,
): Promise<void> {
  await showPointer(scope.tabId, point);
  await debuggerManager.command({ tabId: scope.tabId }, "Input.dispatchMouseEvent", {
    type: "mouseMoved", ...point,
  });
  await assertFrameNode(scope, objectId);
  const local = await targetPoint(scope, objectId, backendNodeId);
  await leafHit(scope, local, objectId, backendNodeId);
  const current = await rootPoint(scope, local);
  if (Math.abs(current.x - point.x) > 0.5 || Math.abs(current.y - point.y) > 0.5) {
    throw new ToolError("TOOL_ERROR", "Frame click target moved after mouse movement.");
  }
  await assertFrameNode(scope, objectId);
  await showPress(scope.tabId, point);
  await dispatchClicks(scope.tabId, point, clickCount);
}

export async function hover(input: ElementInput): Promise<Record<string, unknown>> {
  return await withElement(input, async (scope, objectId, nativeId) => {
    const local = await targetPoint(scope, objectId, nativeId);
    await leafHit(scope, local, objectId, nativeId);
    const point = await rootPoint(scope, local);
    await assertFrameNode(scope, objectId);
    await showPointer(input.tabId, point);
    await debuggerManager.command({ tabId: input.tabId },
      "Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    return { content: JSON.stringify({ ...point, backendNodeId: input.backendNodeId,
      ...(input.frameId === undefined ? {} : { frameId: input.frameId }) }) };
  });
}
