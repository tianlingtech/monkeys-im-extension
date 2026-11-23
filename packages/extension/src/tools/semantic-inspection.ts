import type { inspectNode, ContentMatch } from "./element-inspection-page.js";

export function inspectSemanticNode(
  this: Node, comparison: ContentMatch, inspect: typeof inspectNode,
) {
  const element = this instanceof Element ? this : this.parentElement;
  if (!element) return { error: "STALE_ELEMENT" };
  const result = inspect.call(element, comparison);
  if ("error" in result || this instanceof Element) return result;
  const text = this.textContent ?? "";
  return { ...result,
    text: result.sensitive ? "[REDACTED]" : text.slice(0, 4000),
    textTruncated: text.length > 4000,
    contentMatched: comparison.state === "text" && !result.sensitive
      && (comparison.match === "contains" ? text.includes(comparison.expected!)
        : text === comparison.expected),
  };
}
