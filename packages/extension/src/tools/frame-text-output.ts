import { ToolError } from "../errors.js";

export interface FrameText {
  frameId: string;
  parentFrameId: string | null;
  title: string;
  url: string;
  sourceTag: string;
  text: string;
  truncated: boolean;
  error?: string;
}

export function renderFrames(
  records: FrameText[],
  omitted: number,
  discoveryTruncated: boolean,
  maxChars: number,
): { content: string } {
  let frames = records;
  const format = (limit: number) => JSON.stringify({
    frames: frames.map((frame) => ({ ...frame, text: frame.text.slice(0, limit),
      truncated: frame.truncated || frame.text.length > limit })),
    omitted: omitted + records.length - frames.length,
    truncated: discoveryTruncated || omitted > 0 || frames.length < records.length
      || frames.some((frame) => frame.truncated || frame.text.length > limit),
  });
  while (frames.length > 0 && format(0).length > maxChars) frames = frames.slice(0, -1);
  if (frames.length === 0) {
    throw new ToolError("TOOL_ERROR", "Frame metadata exceeds maxChars; increase it.");
  }
  let content = format(0);
  let low = 0;
  let high = maxChars;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = format(middle);
    if (candidate.length <= maxChars) {
      content = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  return { content };
}
