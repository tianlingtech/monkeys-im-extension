import { createHash } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { z } from "zod";

export const binary = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
export const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const Route = z.enum(["/", "/redirect", "/target", "/binary", "/empty",
  "/large", "/exact", "/slow", "/disconnect", "/json", "/audit"]);
const Redirect = z.object({ status: z.coerce.number().pipe(z.union([
  z.literal(302), z.literal(307),
])), cross: z.enum(["yes", "no"]) });
const html = "<!doctype html><title>Request feedback fixture</title>" +
  "<h1>Request feedback</h1><p>Local synthetic request fixture</p>";
type Entry = { path: string; method: string; query: string; at: number };

function json(response: ServerResponse, value: unknown) {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

function delayed(response: ServerResponse, timers: Set<NodeJS.Timeout>,
  body: Buffer, stream: boolean) {
  if (stream) {
    response.writeHead(200, { "Content-Type": "application/octet-stream" });
    response.write(body);
  }
  const timer = setTimeout(() => {
    timers.delete(timer);
    if (!stream) response.writeHead(200, { "Content-Type": "text/plain" });
    response.end(stream ? undefined : "Slow complete");
  }, 1500);
  timers.add(timer);
  response.once("close", () => { clearTimeout(timer); timers.delete(timer); });
}

function serve(path: z.infer<typeof Route>, url: URL, response: ServerResponse,
  targetOrigin: string, timers: Set<NodeJS.Timeout>) {
  if (path === "/") {
    response.writeHead(200, { "Content-Type": "text/html" });
    return void response.end(html);
  }
  if (path === "/redirect") {
    const parsed = Redirect.safeParse(Object.fromEntries(url.searchParams));
    if (!parsed.success) return void response.writeHead(400).end();
    const location = parsed.data.cross === "yes" ? `${targetOrigin}/target` : "/target";
    response.writeHead(parsed.data.status, { Location: location });
    return void response.end();
  }
  if (path === "/disconnect") {
    if (response.req.method === "GET") {
      response.writeHead(200, { "Content-Type": "text/plain", "Content-Length": 100 });
      response.write("partial");
      setImmediate(() => response.destroy());
      return;
    }
    return void response.destroy();
  }
  if (path === "/slow") return delayed(response, timers, binary, false);
  if (path === "/exact") {
    return delayed(response, timers, binary.subarray(0, 100), true);
  }
  if (path === "/empty") return void response.writeHead(204).end();
  if (path === "/json") return json(response, { visible: "ordinary sentinel",
    token: "synthetic-token-secret", nested: { password: "synthetic-pass-secret" } });
  if (path === "/target") return json(response, { reached: true });
  response.writeHead(200, { "Content-Type": "application/octet-stream" });
  response.end(path === "/large" ? Buffer.alloc(100_000, 0xab) : binary);
}

export async function startRequestFeedbackFixture() {
  const audit: Entry[] = [];
  const timers = new Set<NodeJS.Timeout>();
  let targetOrigin = "";
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const route = Route.safeParse(url.pathname);
    if (!route.success) return void response.writeHead(404).end();
    if (route.data === "/audit") return json(response, { requests: audit });
    audit.push({ path: route.data, method: request.method ?? "GET",
      query: url.search, at: Date.now() });
    response.setHeader("Cache-Control", "no-store");
    try { serve(route.data, url, response, targetOrigin, timers); }
    catch (error) {
      process.stderr.write(`Request feedback fixture failed: ${String(error)}\n`);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = z.object({ port: z.number() }).parse(server.address());
  return {
    origin: `http://127.0.0.1:${address.port}`,
    target: (origin: string) => { targetOrigin = z.url().parse(origin); },
    close: async () => {
      for (const timer of timers) clearTimeout(timer);
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}
