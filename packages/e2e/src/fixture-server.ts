import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { z } from "zod";

const FixturePathSchema = z.enum([
  "/test-page.html",
  "/compat-page.html",
  "/compat-frame.html",
  "/download/report.txt",
  "/observability-page.html",
]);

export const DOWNLOAD_REPORT = "mie download fixture\n";

export interface FixtureServer {
  port: number;
  close(): Promise<void>;
}

export async function startFixtureServer(): Promise<FixtureServer> {
  const server = createServer(handleFixtureRequest);
  server.on("connection", (socket) => {
    process.stdout.write(`${JSON.stringify({
      fixtureEvent: "connection", remotePort: socket.remotePort,
    })}\n`);
    socket.once("data", (data: Buffer) => {
      process.stdout.write(`${JSON.stringify({
        fixtureEvent: "first-data", remotePort: socket.remotePort,
        firstBytes: data.subarray(0, 8).toString("hex"),
      })}\n`);
    });
  });
  server.on("clientError", (error: NodeJS.ErrnoException, socket) => {
    process.stderr.write(`${JSON.stringify({
      fixtureEvent: "client-error", code: error.code,
    })}\n`);
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Fixture server did not expose a TCP port.");
  }
  return {
    port: address.port,
    close: async () => await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

function handleFixtureRequest(
  request: IncomingMessage,
  response: ServerResponse,
): void {
  process.stdout.write(`${JSON.stringify({
    fixtureEvent: "request", remotePort: request.socket.remotePort,
    method: request.method, url: request.url,
  })}\n`);
  if (request.method !== "GET") {
    response.writeHead(405).end();
    return;
  }
  void serveFixture(request.url, response).catch((error: unknown) => {
    console.error("Fixture request failed.", error);
    response.writeHead(500).end();
  });
}

async function serveFixture(
  requestUrl: string | undefined,
  response: ServerResponse,
): Promise<void> {
  const requestedPath = requestUrl?.split("?")[0];
  const pathname = requestedPath === "/" ? "/compat-page.html" : requestedPath;
  response.setHeader("Cache-Control", "no-store");
  if (pathname === "/api/redirect") {
    response.writeHead(302, { Location: "/api/data" }).end();
    return;
  }
  if (pathname === "/api/disconnect") {
    response.destroy();
    return;
  }
  if (pathname === "/api/data") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ source: "server" }));
    return;
  }
  const fixture = FixturePathSchema.safeParse(pathname);
  if (!fixture.success) {
    response.writeHead(404).end();
    return;
  }
  if (fixture.data === "/download/report.txt") {
    response.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": 'attachment; filename="report.txt"',
    });
    response.end(DOWNLOAD_REPORT);
    return;
  }
  const file = new URL(`../fixtures${fixture.data}`, import.meta.url);
  const body = await readFile(file);
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(body);
}
