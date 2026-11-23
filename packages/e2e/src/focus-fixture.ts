import { createServer, type ServerResponse } from "node:http";
import { z } from "zod";

export async function startFocusFixture() {
  const pending = new Map<string, ServerResponse>();
  const requests: unknown[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push({ event: "request", path: url.pathname, at: Date.now() });
    response.on("close", () => {
      requests.push({ event: "close", path: url.pathname, at: Date.now() });
      pending.delete(url.pathname);
    });
    if (url.pathname.startsWith("/hold/")) {
      pending.set(url.pathname, response);
      return;
    }
    if (url.pathname !== "/fast") return void response.writeHead(404).end();
    response.writeHead(200, {
      "Content-Type": "text/html", "Cache-Control": "no-store",
    });
    response.end("<!doctype html><title>Focus fixture</title><h1>Focus ready</h1>");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = z.object({ port: z.number().int().positive() })
    .parse(server.address());
  return {
    origin: `http://127.0.0.1:${address.port}`, requests,
    pending: (path: string) => pending.has(path),
    release: (path: string) => {
      const response = pending.get(path);
      if (!response) throw new Error(`No held response for ${path}.`);
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<!doctype html><title>Slow ready</title><h1>Slow ready</h1>");
    },
    close: async () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
