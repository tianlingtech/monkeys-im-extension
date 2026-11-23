import { z } from "zod";

import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";

const MAX_SELECTOR_NODES = 1000;
const DocumentSchema = z.object({ root: z.object({ nodeId: z.number().int() }) });
const NodeIdsSchema = z.object({ nodeIds: z.array(z.number().int()) });
const DescribeSchema = z.object({
  node: z.object({ backendNodeId: z.number().int() }),
});

export async function selectorBackendIds(
  tabId: number, selector: string,
): Promise<Set<number>> {
  const document = DocumentSchema.parse(
    await debuggerManager.send<unknown>(tabId, "DOM.getDocument", { depth: 0 }),
  );
  let nodeIds: number[];
  try {
    nodeIds = NodeIdsSchema.parse(await debuggerManager.send<unknown>(
      tabId, "DOM.querySelectorAll", { nodeId: document.root.nodeId, selector },
    )).nodeIds;
  } catch (error) {
    if (!/querying|selector/i.test(String(error))) throw error;
    throw new ToolError("TOOL_ERROR",
      `Invalid CSS selector ${JSON.stringify(selector)}.`, { cause: error });
  }
  const described = await Promise.all(nodeIds.slice(0, MAX_SELECTOR_NODES).map(
    async (nodeId) => DescribeSchema.parse(await debuggerManager.send<unknown>(
      tabId, "DOM.describeNode", { nodeId },
    )).node.backendNodeId,
  ));
  return new Set(described);
}
