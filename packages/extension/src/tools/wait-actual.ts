const LAYOUT_FIELDS = ["rect", "computedStyle", "clientWidth", "clientHeight",
  "scrollWidth", "scrollHeight"];
const CONTEXT_CHARS = 100;
const MATCHED_CHARS = 200;

interface ContentWait { state: string; expected?: string; match?: string }

function excerpt(content: string, input: ContentWait): string {
  const index = input.match === "contains" ? content.indexOf(input.expected!) : -1;
  if (index < 0) return content.slice(0, MATCHED_CHARS);
  return content.slice(Math.max(0, index - CONTEXT_CHARS),
    index + input.expected!.length + CONTEXT_CHARS);
}

// Content waits do not need layout, and a matched wait already proves the
// content, so only the text near the match is reported.
export function compactActual<T extends object>(
  input: ContentWait, actual: T, matched: boolean,
): T | Record<string, unknown> {
  if (input.state !== "text" && input.state !== "value") return actual;
  const kept = Object.fromEntries(Object.entries(actual)
    .filter(([key]) => !LAYOUT_FIELDS.includes(key)));
  const content = kept[input.state];
  if (!matched || typeof content !== "string") return kept;
  const short = excerpt(content, input);
  return short.length === content.length ? kept
    : { ...kept, [input.state]: short, [`${input.state}Truncated`]: true };
}
