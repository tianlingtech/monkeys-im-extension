import { z } from "zod";

import { ComputerInputSchema, ScreenshotViewportSchema } from "@mie/tool-defs/schemas";

import { debuggerManager } from "../debugger.js";
import { hitAttributes } from "./hit-attributes.js";
import { ToolError, toToolError } from "../errors.js";
import { startScreenshotTrace, type ScreenshotTrace }
  from "../diagnostics/screenshot-trace.js";
import { dispatchClicks, dispatchDrag } from "./mouse-gestures.js";
import { typeText } from "./type-text.js";
import { keyEditingCommands } from "./key-editing-commands.js";
import { clickFrameNode } from "./frame-click.js";
import { contentQuadPoints } from "./content-quad.js";
import {
  showActivity, showPointer, showPress, withFeedbackHidden,
} from "./visual-feedback.js";

type ComputerInput = z.infer<typeof ComputerInputSchema>;

const ViewportResultSchema = z.object({
  result: z.object({
    value: z.object({
      width: z.number().positive(),
      height: z.number().positive(),
      dpr: z.number().positive(),
      scrollX: z.number().finite().default(0),
      scrollY: z.number().finite().default(0),
      pageState: z.object({
        visibilityState: z.enum(["visible", "hidden", "prerender"]),
        hasFocus: z.boolean(),
      }).strict().nullable().optional().catch(null),
    }),
  }),
});

const ScreenshotResultSchema = z.object({ data: z.string().min(1) });
const HitResultSchema = z.object({ backendNodeId: z.number().int().positive() });
const NodeResultSchema = z.object({
  node: z.object({
    backendNodeId: z.number().int().positive(),
    nodeName: z.string(),
    attributes: z.array(z.string()).optional(),
  }),
});
const ResolveNodeResultSchema = z.object({
  object: z.object({ objectId: z.string().min(1) }).passthrough(),
});
const BooleanCallResultSchema = z.object({
  result: z.object({ value: z.boolean() }).passthrough(),
});

interface KeyDefinition {
  code: string;
  key: string;
  text?: string;
  virtualKeyCode: number;
}

const SPECIAL_KEYS: Record<string, KeyDefinition> = {
  Backspace: { key: "Backspace", code: "Backspace", virtualKeyCode: 8 },
  Tab: { key: "Tab", code: "Tab", virtualKeyCode: 9 },
  Enter: { key: "Enter", code: "Enter", virtualKeyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", virtualKeyCode: 27 },
  Space: { key: " ", code: "Space", virtualKeyCode: 32, text: " " },
  PageUp: { key: "PageUp", code: "PageUp", virtualKeyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", virtualKeyCode: 34 },
  End: { key: "End", code: "End", virtualKeyCode: 35 },
  Home: { key: "Home", code: "Home", virtualKeyCode: 36 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", virtualKeyCode: 37 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", virtualKeyCode: 38 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", virtualKeyCode: 39 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", virtualKeyCode: 40 },
  Delete: { key: "Delete", code: "Delete", virtualKeyCode: 46 },
};

const ROOT_HIT_NOTE = "Hit the document root, not a control: the point is empty "
  + "or the page is inert (e.g. a modal is closing). Verify before continuing.";

interface HitTestNode {
  nodeType?: number;
  parentNode?: HitTestNode | null;
  element?: HitTestNode;
  contains(node: HitTestNode): boolean;
  getRootNode(): { host?: HitTestNode };
}

export function hitIsWithinTargetNode(
  this: HitTestNode,
  hit: HitTestNode,
): boolean {
  // Hit testing never returns text nodes, so a text target matches via its parent.
  const target = this.nodeType === 3 && this.parentNode ? this.parentNode : this;
  // A pseudo-element hit resolves to a CSSPseudoElement, which is not a Node.
  let candidate: HitTestNode | undefined = hit.element ?? hit;
  while (candidate) {
    if (target === candidate || target.contains(candidate)) {
      return true;
    }
    const host: HitTestNode | undefined = candidate.getRootNode().host;
    if (!host || host === candidate) {
      return false;
    }
    candidate = host;
  }
  return false;
}

interface Point {
  x: number;
  y: number;
  targetBackendNodeId?: number;
}

type Viewport = z.infer<typeof ViewportResultSchema>["result"]["value"];

async function viewport(tabId: number, pageState = false): Promise<Viewport> {
  const result = await debuggerManager.send<unknown>(tabId, "Runtime.evaluate", {
    expression:
      "({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, " +
      "scrollX: window.scrollX, scrollY: window.scrollY" + (pageState
        ? ", pageState: (() => { try { return {visibilityState: document.visibilityState, "
          + "hasFocus: document.hasFocus()}; } catch { return null; } })()"
        : "") + " })",
    returnByValue: true,
  });
  return ViewportResultSchema.parse(result).result.value;
}

async function screenshot(input: ComputerInput): Promise<Record<string, unknown>> {
  const trace = await startScreenshotTrace(input);
  try {
    const result = await withFeedbackHidden(input.tabId,
      async () => await captureViewport(input, trace));
    trace.finish();
    return { ...result, ...trace.metadata() };
  } catch (error) {
    trace.finish(error);
    throw trace.failure(error);
  }
}

async function captureViewport(input: ComputerInput,
  trace: ScreenshotTrace): Promise<Record<string, unknown>> {
  const dimensions = await viewport(input.tabId, true);
  trace.prepared(dimensions, undefined);
  const clip = ScreenshotViewportSchema.parse(input.clip ?? { x: 0, y: 0,
    width: dimensions.width, height: dimensions.height });
  if (clip.x + clip.width > dimensions.width || clip.y + clip.height > dimensions.height) {
    throw new ToolError("TOOL_ERROR", "Screenshot clip must fit inside the viewport.");
  }
  const scale = input.scale ?? 1;
  const width = Math.round(clip.width * scale);
  const height = Math.round(clip.height * scale);
  if (width < 1 || height < 1) {
    throw new ToolError("TOOL_ERROR", "Screenshot dimensions must be at least one pixel.");
  }
  const format = input.format ?? "png";
  const params = {
    format, ...(input.quality === undefined ? {} : { quality: input.quality }),
    captureBeyondViewport: false as const,
    clip: { x: dimensions.scrollX + clip.x, y: dimensions.scrollY + clip.y,
      width: clip.width, height: clip.height, scale: scale / dimensions.dpr },
  };
  trace.prepared(dimensions, params);
  const raw = await debuggerManager.send<unknown>(input.tabId,
    "Page.captureScreenshot", params, trace.command);
  const result = ScreenshotResultSchema.parse(raw);
  return { base64: result.data, mimeType: `image/${format}`, width, height,
    screenshotViewport: clip };
}

async function drag(input: ComputerInput): Promise<Record<string, unknown>> {
  const from = required(input.coordinate, "coordinate");
  const to = required(input.toCoordinate, "toCoordinate");
  const dimensions = await viewport(input.tabId);
  if ([from, to].some(([x, y]) => x >= dimensions.width || y >= dimensions.height)) {
    throw new ToolError("TOOL_ERROR", "Drag points must fit inside the viewport.");
  }
  const start = { x: from[0], y: from[1] };
  const end = { x: to[0], y: to[1] };
  await showPointer(input.tabId, start);
  await dispatchDrag(input.tabId, start, end);
  return { from: start, to: end };
}

async function pointForBackendNode(
  tabId: number,
  backendNodeId: number,
): Promise<Point> {
  await debuggerManager.send(tabId, "DOM.scrollIntoViewIfNeeded", {
    backendNodeId,
  });
  const raw = await debuggerManager.send<unknown>(tabId, "DOM.getContentQuads", {
    backendNodeId,
  });
  return {
    ...contentQuadPoints(raw, await viewport(tabId))[0]!,
    targetBackendNodeId: backendNodeId,
  };
}

async function describeHit(
  tabId: number,
  point: Point,
): Promise<Record<string, unknown>> {
  const dimensions = await viewport(tabId);
  const location = HitResultSchema.parse(
    await debuggerManager.send<unknown>(tabId, "DOM.getNodeForLocation", {
      x: Math.round(point.x + dimensions.scrollX),
      y: Math.round(point.y + dimensions.scrollY),
    }),
  );
  const described = NodeResultSchema.parse(
    await debuggerManager.send<unknown>(tabId, "DOM.describeNode", {
      backendNodeId: location.backendNodeId,
    }),
  ).node;
  const withinTarget =
    point.targetBackendNodeId === undefined
      ? true
      : await isHitWithinTarget(
          tabId,
          point.targetBackendNodeId,
          described.backendNodeId,
        );
  return {
    backendNodeId: described.backendNodeId,
    nodeName: described.nodeName,
    ...hitAttributes(described.attributes),
    obscured: !withinTarget,
    ...(["HTML", "BODY"].includes(described.nodeName) ? { note: ROOT_HIT_NOTE } : {}),
  };
}

async function isHitWithinTarget(
  tabId: number,
  targetBackendNodeId: number,
  hitBackendNodeId: number,
): Promise<boolean> {
  if (targetBackendNodeId === hitBackendNodeId) {
    return true;
  }
  const [target, hit] = await Promise.all([
    resolveNode(tabId, targetBackendNodeId),
    resolveNode(tabId, hitBackendNodeId),
  ]);
  try {
    const raw = await debuggerManager.send<unknown>(
      tabId,
      "Runtime.callFunctionOn",
      {
        objectId: target,
        functionDeclaration: hitIsWithinTargetNode.toString(),
        arguments: [{ objectId: hit }],
        returnByValue: true,
      },
    );
    return BooleanCallResultSchema.parse(raw).result.value;
  } finally {
    await Promise.all([releaseObject(tabId, target), releaseObject(tabId, hit)]);
  }
}

async function resolveNode(tabId: number, backendNodeId: number): Promise<string> {
  const raw = await debuggerManager.send<unknown>(tabId, "DOM.resolveNode", {
    backendNodeId,
  });
  return ResolveNodeResultSchema.parse(raw).object.objectId;
}

async function releaseObject(tabId: number, objectId: string): Promise<void> {
  await debuggerManager.send(tabId, "Runtime.releaseObject", { objectId });
}

function required<T>(value: T | undefined, field: string): T {
  if (value === undefined) {
    throw new ToolError("TOOL_ERROR", `computer action requires ${field}.`);
  }
  return value;
}

async function click(input: ComputerInput): Promise<Record<string, unknown>> {
  if (input.frameId !== undefined) {
    return await clickFrameNode(input.tabId, input.frameId,
      required(input.backendNodeId, "backendNodeId"), input.clickCount);
  }
  const point = input.coordinate
    ? { x: input.coordinate[0], y: input.coordinate[1] }
    : await pointForBackendNode(
        input.tabId,
        required(input.backendNodeId, "coordinate or backendNodeId"),
      );
  const hit = await describeHit(input.tabId, point);
  await showPointer(input.tabId, point);
  await debuggerManager.send(input.tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: point.x,
    y: point.y,
  });
  await showPress(input.tabId, point);
  await dispatchClicks(input.tabId, point, input.clickCount);
  return { x: point.x, y: point.y, hit };
}

function modifierBits(modifiers: readonly string[] | undefined): number {
  const values: Record<string, number> = {
    Alt: 1,
    Control: 2,
    Meta: 4,
    Shift: 8,
  };
  return (modifiers ?? []).reduce((bits, name) => bits | values[name]!, 0);
}

const activeKeyTabs = new Set<number>();

async function dispatchKey(
  tabId: number, fields: Record<string, unknown>,
  pressFields: Record<string, unknown>, holdMs: number,
) {
  if (activeKeyTabs.has(tabId)) {
    throw new ToolError("TOOL_ERROR", "Another key action is active on this tab.");
  }
  activeKeyTabs.add(tabId);
  try {
    await showActivity(tabId);
    await debuggerManager.ensureAttached(tabId);
    await withKeyPress(tabId, fields, pressFields, holdMs);
  } finally {
    activeKeyTabs.delete(tabId);
  }
}

async function withKeyPress(
  tabId: number, fields: Record<string, unknown>,
  pressFields: Record<string, unknown>, holdMs: number,
) {
  let detached = false;
  const unsubscribe = debuggerManager.onDetached((affectedTab) => {
    if (affectedTab === tabId) detached = true;
  });
  const checkConnection = () => {
    if (detached) {
      throw new ToolError("TOOL_ERROR", "The debugger disconnected during the key action.");
    }
  };
  let failure: unknown;
  try {
    await debuggerManager.command({ tabId }, "Input.dispatchKeyEvent", {
      ...fields, ...pressFields, type: "keyDown",
    });
    if (holdMs > 0 && !detached) {
      await new Promise((resolve) => setTimeout(resolve, holdMs));
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      checkConnection();
      await debuggerManager.command({ tabId }, "Input.dispatchKeyEvent", {
        ...fields, type: "keyUp",
      });
      checkConnection();
    } catch (error) {
      const releaseError = toToolError(error);
      throw new ToolError(releaseError.code, `Key release failed: ${releaseError.message}`, {
        cause: failure === undefined ? error : new AggregateError([failure, error]),
      });
    } finally {
      unsubscribe();
    }
  }
}

async function key(input: ComputerInput): Promise<Record<string, unknown>> {
  const keyValue = required(input.key, "key");
  const modifiers = modifierBits(input.modifiers);
  const definition = keyDefinition(keyValue);
  const hasCommandModifier = input.modifiers?.some((modifier) => {
    return modifier === "Alt" || modifier === "Control" || modifier === "Meta";
  });
  const text = hasCommandModifier ? undefined : definition.text;
  const commands = await keyEditingCommands(keyValue, input.modifiers);
  await dispatchKey(input.tabId, {
    key: definition.key,
    code: definition.code,
    windowsVirtualKeyCode: definition.virtualKeyCode,
    nativeVirtualKeyCode: definition.virtualKeyCode,
    modifiers,
  }, {
    ...(text === undefined ? {} : { text, unmodifiedText: text }),
    ...(commands.length ? { commands } : {}),
  }, input.holdMs ?? 0);
  return { key: keyValue };
}

function keyDefinition(keyValue: string): KeyDefinition {
  const special = SPECIAL_KEYS[keyValue];
  if (special) {
    return special;
  }
  if (keyValue.length !== 1) {
    return { key: keyValue, code: keyValue, virtualKeyCode: 0 };
  }
  const upper = keyValue.toUpperCase();
  const code = /^[A-Z]$/.test(upper)
    ? `Key${upper}`
    : /^\d$/.test(keyValue)
      ? `Digit${keyValue}`
      : keyValue;
  return {
    key: keyValue,
    code,
    text: keyValue,
    virtualKeyCode: upper.charCodeAt(0),
  };
}

async function scroll(input: ComputerInput): Promise<Record<string, unknown>> {
  const direction = required(input.direction, "direction");
  const distance = required(input.distance, "distance");
  const dimensions = await viewport(input.tabId);
  const vertical = direction === "up" || direction === "down";
  const sign = direction === "up" || direction === "left" ? -1 : 1;
  const point = input.coordinate
    ? { x: input.coordinate[0], y: input.coordinate[1] }
    : { x: dimensions.width / 2, y: dimensions.height / 2 };
  await showPointer(input.tabId, point);
  await debuggerManager.send(input.tabId, "Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: point.x,
    y: point.y,
    deltaX: vertical ? 0 : sign * distance,
    deltaY: vertical ? sign * distance : 0,
  });
  return { direction, distance, point };
}

export async function computer(input: ComputerInput): Promise<Record<string, unknown>> {
  try {
    switch (input.action) {
      case "screenshot":
        if (input.savePath !== undefined || input.overwrite !== undefined) {
          throw new ToolError("TOOL_ERROR", "Screenshot saving requires the MCP server.");
        }
        return await screenshot(input);
      case "drag":
        return await drag(input);
      case "click":
        return await click(input);
      case "type":
        return await typeText({ ...input, text: required(input.text, "text") });
      case "key":
        return await key(input);
      case "scroll":
        return await scroll(input);
      case "wait": {
        const milliseconds = required(input.milliseconds, "milliseconds");
        await new Promise((resolve) => setTimeout(resolve, milliseconds));
        return { waitedMs: milliseconds };
      }
      default:
        throw new ToolError("TOOL_ERROR", "Unsupported computer action.");
    }
  } catch (error) {
    throw toToolError(error);
  }
}
