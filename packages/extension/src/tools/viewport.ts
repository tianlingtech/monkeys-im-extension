import { z } from "zod";
import type { SetViewportInputSchema } from "@mie/tool-defs/schemas";
import { debuggerManager } from "../debugger.js";
import { assertManagedTab } from "./tabs.js";
import { evaluationValue } from "./element-inspection.js";

const MetricsSchema = z.object({ width: z.number().positive(),
  height: z.number().positive(), deviceScaleFactor: z.number().positive() });

// Mirrors DevTools device mode: mobile implies touch, which drives
// pointer/hover media queries and navigator.maxTouchPoints.
async function setTouchEmulation(tabId: number, enabled: boolean): Promise<void> {
  await debuggerManager.send(tabId, "Emulation.setTouchEmulationEnabled",
    enabled ? { enabled, maxTouchPoints: 5 } : { enabled });
}

export async function setViewport(input: z.infer<typeof SetViewportInputSchema>) {
  await assertManagedTab(input.tabId);
  if (input.reset) {
    await debuggerManager.send(input.tabId, "Emulation.clearDeviceMetricsOverride");
    await debuggerManager.send(input.tabId, "Emulation.setEmulatedMedia", {
      features: [],
    });
    await setTouchEmulation(input.tabId, false);
  } else if (input.width !== undefined) {
    const mobile = input.mobile ?? false;
    await debuggerManager.send(input.tabId, "Emulation.setDeviceMetricsOverride", {
      width: input.width, height: input.height,
      deviceScaleFactor: input.deviceScaleFactor ?? 1, mobile,
    });
    await setTouchEmulation(input.tabId, mobile);
  }
  if (input.colorScheme !== undefined) {
    await debuggerManager.send(input.tabId, "Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: input.colorScheme }],
    });
  }
  const expected = input.reset ? undefined : input.width;
  const actual = await settledMetrics(input.tabId, expected);
  return { content: JSON.stringify({ ...actual, reset: input.reset === true }) };
}

async function readMetrics(tabId: number) {
  return MetricsSchema.parse(evaluationValue(await debuggerManager.send(
    tabId, "Runtime.evaluate", {
      expression: "({width:innerWidth,height:innerHeight," +
        "deviceScaleFactor:devicePixelRatio})", returnByValue: true,
    },
  )));
}

// The override can take a frame to reach the page, so re-read briefly instead
// of reporting the stale window size.
async function settledMetrics(tabId: number, expectedWidth?: number, attempts = 5) {
  const metrics = await readMetrics(tabId);
  if (expectedWidth === undefined || metrics.width === expectedWidth || attempts <= 1) {
    return metrics;
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  return await settledMetrics(tabId, expectedWidth, attempts - 1);
}
