import { RE2JS } from "re2js";

export const MAX_PATTERN_PROGRAM_SIZE = 128;

export function observationPattern(
  pattern: string | undefined,
  mode: "substring" | "regex" | undefined,
  ignoreCase: boolean,
): (value: string) => boolean {
  if (pattern === undefined) return () => true;
  if (mode === "regex") {
    const compiled = RE2JS.compile(pattern, ignoreCase ? RE2JS.CASE_INSENSITIVE : 0);
    if (compiled.programSize() > MAX_PATTERN_PROGRAM_SIZE) {
      throw new Error("Regular expression exceeds the compiled size limit.");
    }
    return (value) => compiled.matcher(value).find();
  }
  const needle = ignoreCase ? pattern.toLowerCase() : pattern;
  return (value) => (ignoreCase ? value.toLowerCase() : value).includes(needle);
}
