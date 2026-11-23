export function extractRef(content: string, role: string, label: string): number {
  const prefix = `${role} ${JSON.stringify(label)}`;
  const line = content.split("\n").find((candidate) => {
    return candidate.trimStart().startsWith(prefix);
  });
  const match = line?.match(/\[ref_(\d+)\]/);
  if (!match?.[1]) {
    throw new Error(`read_page did not expose a ${role} ref for ${label}.`);
  }
  return Number(match[1]);
}
