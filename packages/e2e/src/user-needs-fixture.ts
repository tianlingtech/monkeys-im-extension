import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { z } from "zod";

const RouteSchema = z.enum([
  "/", "/arrived", "/api/session", "/api/write", "/api/head",
  "/api/redirect", "/api/cross-redirect", "/api/large", "/api/slow",
  "/api/disconnect", "/api/redact", "/api/audit",
  "/api/exact-stream",
]);
const WriteSchema = z.object({ value: z.string().max(100) }).strict();
const DelaySchema = z.coerce.number().int().min(1).max(5000);

export interface UserNeedsFixture {
  origin: string;
  close(): Promise<void>;
}

interface FixtureState {
  session: string;
  requests: Array<{ path: string; method: string; authenticated: boolean }>;
  writes: number;
  timers: Set<ReturnType<typeof setTimeout>>;
}

export async function startUserNeedsFixture(): Promise<UserNeedsFixture> {
  const state: FixtureState = {
    session: randomUUID(), requests: [], writes: 0, timers: new Set(),
  };
  const server = createServer((request, response) => {
    void serve(request, response, state).catch((error: unknown) => {
      process.stderr.write(`User needs fixture error: ${String(error)}\n`);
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
      for (const timer of state.timers) clearTimeout(timer);
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
  state: FixtureState,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const route = RouteSchema.safeParse(url.pathname);
  if (!route.success) return void response.writeHead(404).end();
  const authenticated = request.headers.cookie?.split("; ")
    .includes(`mie_fixture_session=${state.session}`) ?? false;
  if (route.data !== "/api/audit") {
    state.requests.push({
      path: route.data, method: request.method ?? "GET", authenticated,
    });
  }
  response.setHeader("Cache-Control", "no-store");
  if (route.data === "/" || route.data === "/arrived") {
    response.setHeader("Set-Cookie",
      `mie_fixture_session=${state.session}; HttpOnly; SameSite=Strict; Path=/`);
    const file = new URL("../fixtures/user-needs-page.html", import.meta.url);
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(await readFile(file));
    return;
  }
  if (route.data === "/api/audit") {
    return json(response, 200, { writes: state.writes, requests: state.requests });
  }
  if (route.data === "/api/write") {
    return await write(request, response, state, authenticated);
  }
  if (route.data === "/api/session") {
    return json(response, authenticated ? 200 : 401, { authenticated });
  }
  await serveResponse(route.data, url, response, state);
}

async function write(
  request: IncomingMessage,
  response: ServerResponse,
  state: FixtureState,
  authenticated: boolean,
): Promise<void> {
  if (!authenticated) return json(response, 401, { error: "Unauthenticated" });
  if (request.method !== "POST") return void response.writeHead(405).end();
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (Buffer.byteLength(body) > 1024) {
      return json(response, 413, { error: "Body too large" });
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return json(response, 400, { error: "Invalid JSON" });
  }
  const value = WriteSchema.safeParse(parsed);
  if (!value.success) return json(response, 422, { error: "Invalid value" });
  state.writes += 1;
  json(response, 200, { accepted: value.data.value, writes: state.writes });
}

async function serveResponse(
  route: string, url: URL, response: ServerResponse, state: FixtureState,
): Promise<void> {
  switch (route) {
    case "/api/head":
      return void response.writeHead(204, { "X-Fixture-Private": "omit-me" }).end();
    case "/api/redirect":
      return void response.writeHead(302, { Location: "/api/session" }).end();
    case "/api/cross-redirect":
      return void response.writeHead(302, {
        Location: "http://localhost:1/not-contacted",
      }).end();
    case "/api/large":
      response.writeHead(200, { "Content-Type": "text/plain" });
      return void response.end("L".repeat(2 * 1024 * 1024));
    case "/api/exact-stream": {
      response.writeHead(200, { "Content-Type": "text/plain" });
      response.write("E".repeat(100));
      const timer = setTimeout(() => {
        state.timers.delete(timer);
        response.end();
      }, 2000);
      state.timers.add(timer);
      return;
    }
    case "/api/slow": {
      const delay = DelaySchema.safeParse(url.searchParams.get("delay") ?? 1000);
      if (!delay.success) return json(response, 400, { error: "Invalid delay" });
      const timer = setTimeout(() => {
        state.timers.delete(timer);
        json(response, 200, { slow: true });
      }, delay.data);
      state.timers.add(timer);
      return;
    }
    case "/api/disconnect":
      return void response.destroy();
    case "/api/redact":
      response.setHeader("X-Fixture-Private", "fixture-header-secret");
      return json(response, 200, {
        ordinary: "visible sentinel", token: "fixture-token-secret",
        nested: [{ password: "fixture-password-secret", ok: "visible" }],
      });
    default:
      return void response.writeHead(404).end();
  }
}
