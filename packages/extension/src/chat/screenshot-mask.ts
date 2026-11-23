import { debuggerManager } from "../debugger.js";
import { chatError } from "./privacy.js";
import { z } from "zod";

export function maskSensitiveInputs(id: string): void {
  if (document.fullscreenElement)
    throw new Error("Fullscreen screenshots are not permitted.");
  const layer = document.createElement("div");
  layer.id = id;
  layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
  const sensitive = /password|passwd|secret|token|api[-_ ]?key|session|one-time-code/i;
  const cover = (node: Element) => {
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const mask = document.createElement("div");
    mask.style.cssText =
      `position:fixed;background:#202020;color:transparent;` +
      `left:${rect.x - 2}px;top:${rect.y - 2}px;` +
      `width:${rect.width + 4}px;height:${rect.height + 4}px;border-radius:4px`;
    layer.append(mask);
  };
  const scan = (root: Document | ShadowRoot) => {
    for (const node of root.querySelectorAll("*")) {
      if (node.matches("dialog[open],:popover-open")) {
        throw new Error("Top-layer screenshots are not permitted. Use page text.");
      }
      if (node.shadowRoot) scan(node.shadowRoot);
      if (node.tagName === "IFRAME") {
        cover(node);
        continue;
      }
      if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
        const label = [
          node.type,
          node.id,
          node.name,
          node.autocomplete,
          node.getAttribute("aria-label") ?? "",
          ...Array.from(node.labels ?? [], (label) => label.textContent ?? ""),
        ].join(" ");
        if (sensitive.test(label)) cover(node);
      }
      if (
        node.childElementCount === 0 &&
        /\b(?:mk[ym]_[\w-]{8,}|sk-(?:proj-|ant-|or-)?[\w-]{8,}|(?:Bearer|Basic)\s+[a-z0-9._~+/=-]{8,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:password|secret|api[ _-]?key|access[ _-]?token)\s*[:=]\s*\S+)/i.test(
          node.textContent ?? "",
        )
      )
        cover(node);
      if (
        node.childElementCount === 0 &&
        /^(?:password|secret|api[ _-]?key|access[ _-]?token|session[ _-]?id)\s*:?$/i.test(
          (node.textContent ?? "").trim(),
        )
      ) {
        if (node.nextElementSibling) cover(node.nextElementSibling);
        if (
          node.parentElement &&
          !["BODY", "HTML"].includes(node.parentElement.tagName)
        ) {
          cover(node.parentElement);
        }
      }
    }
  };
  scan(document);
  document.documentElement.append(layer);
}

export async function withCredentialMasks<T>(
  tabId: number,
  operation: () => Promise<T>,
): Promise<T> {
  const id = `mie-sensitive-${crypto.randomUUID()}`;
  const prepared = await debuggerManager.send<unknown>(tabId, "Runtime.evaluate", {
    expression: `(${maskSensitiveInputs.toString()})(${JSON.stringify(id)})`,
  });
  if (
    !z
      .object({
        result: z.object({ type: z.literal("undefined") }),
        exceptionDetails: z.never().optional(),
      })
      .safeParse(prepared).success
  ) {
    throw new Error("无法遮挡截图中的敏感区域.");
  }
  try {
    return await operation();
  } finally {
    try {
      await debuggerManager.send(tabId, "Runtime.evaluate", {
        expression: `document.getElementById(${JSON.stringify(id)})?.remove()`,
      });
    } catch (error) {
      console.error("Screenshot credential mask cleanup failed.", chatError(error));
    }
  }
}
