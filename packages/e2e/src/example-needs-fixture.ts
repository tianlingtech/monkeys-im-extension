import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { z } from "zod";

const Route = z.enum(["/", "/popup", "/fixture.js", "/api/bootstrap",
  "/api/slow", "/api/binary", "/api/binary-large", "/api/audit"]);
const Delay = z.coerce.number().int().min(1).max(5000);
export const binaryBody = Buffer.from(
  Array.from({ length: 256 }, (_, index) => index),
);
export const binarySha256 = createHash("sha256").update(binaryBody).digest("hex");
type Audit = { path: string; method: string };

function json(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(data));
}

async function route(
  path: z.infer<typeof Route>, url: URL, response: ServerResponse,
  audit: readonly Audit[], timers: Set<ReturnType<typeof setTimeout>>,
): Promise<void> {
  if (path === "/api/audit") return json(response, 200, { audit });
  if (path === "/api/bootstrap") return json(response, 200, { initialized: true });
  if (path === "/api/slow") {
    const delay = Delay.safeParse(url.searchParams.get("delay") ?? 700);
    if (!delay.success) return json(response, 400, { error: "Invalid delay" });
    const timer = setTimeout(() => {
      timers.delete(timer);
      json(response, 200, { complete: true });
    }, delay.data);
    timers.add(timer);
    return;
  }
  if (path === "/api/binary" || path === "/api/binary-large") {
    const body = path === "/api/binary" ? binaryBody
      : Buffer.alloc(2 * 1024 * 1024, 0xab);
    response.writeHead(200, { "Content-Type": "application/octet-stream",
      "Content-Length": body.byteLength });
    response.end(body);
    return;
  }
  const script = path === "/fixture.js";
  const file = script ? "example-needs-page.js" : "example-needs-page.html";
  const data = await readFile(new URL(`../fixtures/${file}`, import.meta.url));
  response.writeHead(200, { "Content-Type": script
    ? "application/javascript" : "text/html; charset=utf-8" });
  response.end(data);
}

export async function startExampleNeedsFixture() {
  const audit: Audit[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const parsed = Route.safeParse(url.pathname);
    if (!parsed.success) return void response.writeHead(404).end();
    if (parsed.data !== "/api/audit") {
      audit.push({ path: parsed.data, method: request.method ?? "GET" });
    }
    response.setHeader("Cache-Control", "no-store");
    void route(parsed.data, url, response, audit, timers).catch((error: unknown) => {
      process.stderr.write(`Example fixture error: ${String(error)}\n`);
      if (!response.headersSent) response.writeHead(500);
      response.end("Fixture failure");
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Fixture did not bind a TCP port.");
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: async () => {
      for (const timer of timers) clearTimeout(timer);
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}
