import { createContext, useContext, useEffect, useState } from "react";
import type { z } from "zod";
import { RESOURCE_SCHEMAS, type ChatResource } from "../../resources.js";

export type ResourceRequest = (
  resource: ChatResource,
  method?: "GET" | "PATCH" | "PUT",
  body?: unknown,
) => Promise<unknown>;
export const ResourceContext = createContext<ResourceRequest | null>(null);

export function useResource<R extends ChatResource>(resource: R) {
  const request = useContext(ResourceContext);
  const [data, setData] = useState<z.infer<(typeof RESOURCE_SCHEMAS)[R]>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const execute = async (method: "GET" | "PATCH" | "PUT" = "GET", body?: unknown) => {
    if (!request) throw new Error("Monkeys is not connected.");
    setBusy(true);
    setError("");
    try {
      const value = RESOURCE_SCHEMAS[resource].parse(
        await request(resource, method, body),
      );
      setData(value as z.infer<(typeof RESOURCE_SCHEMAS)[R]>);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "读取失败, 请重试.");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void execute();
  }, [resource, request]);
  return { data, busy, error, execute };
}
