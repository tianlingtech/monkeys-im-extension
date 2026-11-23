export function effectiveMoreModelIds(
  rows: readonly {
    id: string;
    moreModelsVisible?: boolean | null;
  }[],
  configured: readonly string[] | null | undefined,
): string[] {
  if (configured == null) {
    return rows.filter((row) => row.moreModelsVisible !== false).map((row) => row.id);
  }
  const available = new Set(rows.map((row) => row.id));
  return [...new Set(configured)].filter((id) => available.has(id));
}
