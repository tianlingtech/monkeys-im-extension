import { useResource } from "../adapters/resources.js";
export function useMembership() {
  return useResource("membership");
}
