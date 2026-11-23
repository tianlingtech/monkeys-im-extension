import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";

interface Point { x: number; y: number }

async function mouse(tabId: number, fields: Record<string, unknown>) {
  await debuggerManager.send(tabId, "Input.dispatchMouseEvent", fields);
}

async function withPressed(
  tabId: number, start: Point, clickCount: number,
  work: () => Promise<Point>,
): Promise<void> {
  let point = start;
  let failure: unknown;
  try {
    await mouse(tabId, { type: "mousePressed", ...start,
      button: "left", buttons: 1, clickCount });
    point = await work();
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await mouse(tabId, { type: "mouseReleased", ...point,
        button: "left", buttons: 0, clickCount });
    } catch (error) {
      throw new ToolError("TOOL_ERROR", "Mouse release failed.", {
        cause: failure === undefined ? error : new AggregateError([failure, error]),
      });
    }
  }
}

export async function dispatchClicks(tabId: number, point: Point, count = 1) {
  for (let clickCount = 1; clickCount <= count; clickCount += 1) {
    await withPressed(tabId, point, clickCount, async () => point);
  }
}

export async function dispatchDrag(tabId: number, start: Point, end: Point) {
  await mouse(tabId, { type: "mouseMoved", ...start });
  await withPressed(tabId, start, 1, async () => {
    for (let step = 1; step <= 10; step += 1) {
      const point = { x: start.x + (end.x - start.x) * step / 10,
        y: start.y + (end.y - start.y) * step / 10 };
      await mouse(tabId, { type: "mouseMoved", ...point, button: "left", buttons: 1 });
    }
    return end;
  });
}
