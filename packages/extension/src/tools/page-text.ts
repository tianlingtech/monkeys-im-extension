import { z } from "zod";

export const PageTextSchema = z.object({
  title: z.string(),
  url: z.string(),
  sourceTag: z.string(),
  text: z.string(),
  truncated: z.boolean().optional(),
});
export const EvaluationSchema = z.object({
  result: z.object({ value: z.unknown().optional() }).optional(),
  exceptionDetails: z.object({
    text: z.string().optional(),
    exception: z.object({ description: z.string().optional() }).optional(),
  }).optional(),
});

export function pageText(textLimit?: number) {
  const selectors = [
    "article", "main", '[role="main"]', '[class*="articleBody"]',
    '[class*="post-content"]', '[class*="entry-content"]', ".content", "#content",
  ];
  const source = selectors.map((selector) => document.querySelector(selector))
    .find((element) => element !== null) ?? document.body;
  const clone = source.cloneNode(true) as Element;
  clone.querySelectorAll("script, style, noscript, template, svg")
    .forEach((element) => element.remove());
  const text = (clone.textContent ?? "").replace(/\s+/g, " ").trim();
  return {
    title: document.title,
    url: location.href,
    sourceTag: source.tagName.toLowerCase(),
    text: text.slice(0, textLimit),
    truncated: textLimit !== undefined && text.length > textLimit,
  };
}
