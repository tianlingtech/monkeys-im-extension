import { useResource } from "../adapters/resources.js";

export function useModelFavorites() {
  const resource = useResource("favorites");
  return {
    ids: resource.data?.ids ?? [],
    busy: resource.busy,
    error: resource.error,
    toggle: (modelId: string) =>
      resource.busy
        ? Promise.resolve()
        : resource.execute("PATCH", {
            modelId,
            favorite: !resource.data?.ids.includes(modelId),
          }),
    refresh: () => resource.execute(),
  };
}
