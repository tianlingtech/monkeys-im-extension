export function modelShortName(modelId: string): string {
  const lastSlash = modelId.lastIndexOf("/");
  const segment = lastSlash === -1 ? modelId : modelId.slice(lastSlash + 1);
  return segment || modelId;
}
export function modelPickerName(name: string): string {
  const separator = name.indexOf(": ");
  return separator < 0 ? name : name.slice(separator + 2).trim() || name;
}
