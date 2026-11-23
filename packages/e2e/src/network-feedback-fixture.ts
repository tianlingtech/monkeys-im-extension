import { createServer, type ServerResponse } from "node:http";
import { Script } from "node:vm";
import { z } from "zod";

const Routes = z.enum(["/", "/frame", "/hold", "/stream", "/sse",
  "/redirect", "/done", "/fail", "/favicon.ico"]);
const Query = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/).default("default"),
  pad: z.string().max(4096).optional(),
  source: z.string().max(200).optional(),
}).strict();
const script = `window.networkFixture = {
  handles: {}, completed: [], errors: [],
  start(url, kind = 'fetch') {
    const id = new URL(url, location.href).searchParams.get('id') || url;
    if (kind === 'sse') {
      const source = new EventSource(url);
      source.onerror = () => this.errors.push({id, error:'SSE error'});
      this.handles[id] = source;
    } else if (kind === 'frame') {
      const frame = document.createElement('iframe');
      frame.title = id; frame.src = url; document.body.append(frame);
      this.handles[id] = frame;
    } else {
      const controller = new AbortController();
      this.handles[id] = controller;
      fetch(url, {signal:controller.signal}).then(response => response.text())
        .then(() => this.completed.push(id))
        .catch(error => this.errors.push({id, error:String(error)}));
    }
    return id;
  },
  abort(id) {
    const handle = this.handles[id];
    if (!handle) throw new Error('Unknown fixture handle: ' + id);
    if (handle instanceof AbortController) handle.abort();
    else if (handle instanceof EventSource) handle.close();
    else handle.remove();
    return true;
  }
};`;
const html = `<!doctype html><meta charset="utf-8">
<title>Network feedback fixture</title><h1>Network feedback</h1>
<p>Local synthetic requests, no external services.</p><script>${script}</script>`;
type Held = { response: ServerResponse; path: string };
type Entry = { url: string; id: string; event: string; at: number };

function hold(path: string, id: string, response: ServerResponse,
  pending: Map<string, Held>) {
  if (pending.has(id)) return void response.writeHead(409).end();
  pending.set(id, { response, path });
  response.once("close", () => {
    if (pending.get(id)?.response === response) pending.delete(id);
  });
  if (path === "/hold" || path === "/redirect") return;
  response.writeHead(200, { "Content-Type": path === "/sse"
    ? "text/event-stream" : "text/plain" });
  response.write(path === "/sse" ? "data: ready\n\n" : "stream-ready\n");
}

export async function startNetworkFeedbackFixture() {
  new Script(script);
  const pending = new Map<string, Held>();
  const audit: Entry[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const route = Routes.safeParse(url.pathname);
    const query = Query.safeParse(Object.fromEntries(url.searchParams));
    if (!route.success) return void response.writeHead(404).end();
    if (!query.success || request.method !== "GET") {
      return void response.writeHead(400).end();
    }
    const entry = { url: request.url ?? "/", id: query.data.id };
    audit.push({ ...entry, event: "request", at: Date.now() });
    response.once("close", () => audit.push({ ...entry, event: "close", at: Date.now() }));
    response.setHeader("Cache-Control", "no-store");
    if (route.data === "/favicon.ico") return void response.writeHead(204).end();
    if (route.data === "/" || route.data === "/frame") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return void response.end(html);
    }
    if (route.data === "/done") {
      response.writeHead(200, { "Content-Type": "text/plain" });
      return void response.end("complete");
    }
    if (route.data === "/fail") {
      response.writeHead(200, { "Content-Type": "text/plain", "Content-Length": 100 });
      response.write("partial");
      return void setImmediate(() => response.destroy());
    }
    hold(route.data, query.data.id, response, pending);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject); resolve();
    });
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return {
    origin: `http://127.0.0.1:${port}`,
    audit: () => audit.map(row => ({ ...row })),
    pending: (id: string) => pending.has(id),
    release: (id: string, redirectTo?: string) => {
      const held = pending.get(id);
      if (!held) throw new Error(`No held request: ${id}.`);
      if (redirectTo !== undefined) {
        const next = z.string().regex(/^\/hold\?id=[a-z0-9-]{1,64}$/).parse(redirectTo);
        if (held.path !== "/redirect") throw new Error("Only redirect route can redirect.");
        held.response.writeHead(302, { Location: next });
      } else if (!held.response.headersSent) {
        held.response.writeHead(200, { "Content-Type": "text/plain" });
      }
      held.response.end("complete");
    },
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
