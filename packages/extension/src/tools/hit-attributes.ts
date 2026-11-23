const MAX_NAME_CHARS = 128;
const MAX_VALUE_CHARS = 512;
const MAX_ATTRIBUTES = 32;
const MAX_JSON_CHARS = 4096;

interface HitAttributes {
  attributes: string[];
  attributesTruncated?: true;
  attributesOmitted?: number;
}

export function hitAttributes(values: readonly string[] | undefined): HitAttributes {
  return (values ?? []).reduce<HitAttributes>((result, name, index, all) => {
    if (index % 2 || name.toLowerCase() === "value") return result;
    const value = all[index + 1];
    if (value === undefined) return result;
    const summary = summarize(value);
    const attributes = [...result.attributes, name, summary];
    if (name.length > MAX_NAME_CHARS || attributes.length > MAX_ATTRIBUTES * 2
      || JSON.stringify(attributes).length > MAX_JSON_CHARS) {
      return { ...result, attributesTruncated: true,
        attributesOmitted: (result.attributesOmitted ?? 0) + 1 };
    }
    return { ...result, attributes,
      ...(summary !== value ? { attributesTruncated: true as const } : {}) };
  }, { attributes: [] });
}

function summarize(value: string): string {
  if (/^\s*data:/i.test(value)) {
    const mime = /^\s*data:([a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+)(?=[;,]|$)/i
      .exec(value.slice(0, MAX_NAME_CHARS))?.[1]?.toLowerCase() ?? "unspecified";
    return `[data URL omitted; mime=${mime}; length=${value.length}]`;
  }
  if (value.length <= MAX_VALUE_CHARS) return value;
  const suffix = `...[truncated; length=${value.length}]`;
  return value.slice(0, MAX_VALUE_CHARS - suffix.length) + suffix;
}
