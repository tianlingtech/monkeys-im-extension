import { createHash } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { z } from "zod";

const Route = z.enum(["/", "/popup", "/sse", "/stream", "/media",
  "/api", "/file", "/range", "/empty", "/disconnect", "/no-eof",
  "/redirect302", "/redirect307"]);
const Query = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/).default("default"),
  size: z.coerce.number().int().min(0).max(40_000_000).default(3_300_123),
}).strict();
type Entry = { path: string; id: string; event: string; at: number };
type Held = { response: ServerResponse; path: string };

export function followupBytes(size: number) {
  return Buffer.alloc(size).map((_, i) =>
    (i * 31 + Math.floor(i / 251)) % 256);
}

export const followupDigest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const page = `<!doctype html><title>Browser followups fixture</title>
<h1>Browser followups</h1><p id="status">Ready</p>
<button id="popup" onclick="window.open('/popup')">Open owned popup</button>
<script>
window.fixtureHandles = [];
window.fixtureErrors = [];
window.startFixture = (kind, id) => {
  const url = '/' + kind + '?id=' + encodeURIComponent(id);
  if (kind === 'sse') {
    const source = new EventSource(url);
    source.onerror = () => window.fixtureErrors.push('SSE error: ' + id);
    window.fixtureHandles.push(source);
  } else if (kind === 'media') {
    const media = document.createElement('audio');
    media.preload = 'auto'; media.src = url;
    document.body.append(media); media.load();
    window.fixtureHandles.push(media);
  } else {
    const controller = new AbortController();
    window.fixtureHandles.push(controller);
    fetch(url, {signal: controller.signal}).then(r => r.text())
      .then(() => document.querySelector('#status').textContent = id + ' done')
      .catch(error => window.fixtureErrors.push(String(error)));
  }
  return id;
};
</script>`;

function wavPrefix() {
  const buffer = Buffer.alloc(44 + 4096);
  buffer.write("RIFF"); buffer.writeUInt32LE(320_036, 4);
  buffer.write("WAVEfmt ", 8); buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24); buffer.writeUInt32LE(16_000, 28);
  buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36); buffer.writeUInt32LE(320_000, 40);
  return buffer;
}

function hold(path: string, id: string, response: ServerResponse,
  pending: Map<string, Held>) {
  if (pending.has(id)) return void response.writeHead(409).end();
  pending.set(id, { response, path });
  response.once("close", () => pending.delete(id));
  if (path === "/api") return;
  const mime = path === "/sse" ? "text/event-stream"
    : path === "/media" ? "audio/wav" : "application/octet-stream";
  response.writeHead(200, { "Content-Type": mime });
  response.write(path === "/sse" ? "data: synthetic-ready\n\n"
    : path === "/media" ? wavPrefix() : followupBytes(1024));
}

function serve(path: z.infer<typeof Route>, query: z.infer<typeof Query>,
  response: ServerResponse, pending: Map<string, Held>) {
  if (["/sse", "/stream", "/media", "/api", "/no-eof"].includes(path)) {
    return hold(path, query.id, response, pending);
  }
  if (path === "/" || path === "/popup") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return void response.end(page);
  }
  if (path === "/empty") return void response.writeHead(204).end();
  if (path === "/redirect302" || path === "/redirect307") {
    response.writeHead(path === "/redirect302" ? 302 : 307,
      { Location: "/file?size=257" });
    return void response.end();
  }
  const body = followupBytes(query.size);
  if (path === "/disconnect") {
    response.writeHead(200, { "Content-Type": "application/octet-stream",
      "Content-Length": body.length + 100 });
    response.write(body.subarray(0, 1024));
    setImmediate(() => response.destroy());
    return;
  }
  const partial = path === "/range";
  if (partial && query.size < 1007) {
    return void response.writeHead(416).end();
  }
  const output = partial ? body.subarray(7, 1007) : body;
  response.writeHead(partial ? 206 : 200, {
    "Content-Type": "application/octet-stream",
    "Content-Length": output.length,
    ...(partial ? { "Content-Range":
      `bytes 7-${6 + output.length}/${body.length}` } : {}),
  });
  response.end(output);
}

export async function startFollowupsFixture() {
  const audit: Entry[] = [];
  const pending = new Map<string, Held>();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const route = Route.safeParse(url.pathname);
    const query = Query.safeParse(Object.fromEntries(url.searchParams));
    if (!route.success) return void response.writeHead(404).end();
    if (!query.success) return void response.writeHead(400).end();
    const entry = { path: route.data, id: query.data.id };
    audit.push({ ...entry, event: "request", at: Date.now() });
    response.once("close", () => {
      audit.push({ ...entry, event: "close", at: Date.now() });
    });
    response.setHeader("Cache-Control", "no-store");
    try { serve(route.data, query.data, response, pending); }
    catch (error) {
      process.stderr.write(`Followups fixture failed: ${String(error)}\n`);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject); resolve();
    });
  });
  const address = z.object({ port: z.number() }).parse(server.address());
  return {
    origin: `http://127.0.0.1:${address.port}`,
    audit: () => audit.map(entry => ({ ...entry })),
    pending: (id: string) => pending.has(id),
    release: (id: string) => {
      const held = pending.get(id);
      if (!held) throw new Error(`No held response for ${id}.`);
      if (held.path === "/api") {
        held.response.writeHead(200, { "Content-Type": "application/json" });
        held.response.end(JSON.stringify({ complete: id }));
      } else held.response.end();
    },
    close: async () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
