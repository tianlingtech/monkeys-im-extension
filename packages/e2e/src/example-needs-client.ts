import { SocketClient } from "./socket-client.js";

export async function exampleClient(socketPath: string): Promise<SocketClient> {
  const base = await SocketClient.connect(socketPath);
  return new Proxy(base, {
    get(target, property) {
      if (property === "request") {
        return async (tool: string, args: Record<string, unknown>) => {
          let connection: SocketClient | undefined;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              (async () => {
                connection = await SocketClient.connect(socketPath);
                return await connection.request(tool, args);
              })(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(
                  `Test transport timed out waiting for ${tool}.`,
                )), 35_000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
            connection?.close();
          }
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
