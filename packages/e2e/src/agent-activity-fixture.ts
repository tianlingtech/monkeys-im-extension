import { createServer, type ServerResponse } from "node:http";
import { Script } from "node:vm";
import { z } from "zod";

const Route = z.enum(["/", "/frame", "/held-document", "/hold", "/favicon.ico"]);
const Query = z.object({ id: z.string().regex(/^[a-z0-9-]{1,64}$/).default("default"),
  theme: z.enum(["light", "dark"]).default("light") }).strict();
type Entry = { path: string; id: string; event: string; at: number };
type Held = { response: ServerResponse; document: boolean };

const script = `const state = {clicks:[],inputs:[],focus:[],keys:[]};
window.activityFixtureState = state;
for (const button of document.querySelectorAll('button')) {
  button.addEventListener('click', event => {
    state.clicks.push({id:button.id,trusted:event.isTrusted,at:Date.now()});
    document.getElementById('status').textContent = button.id + ' clicked';
  });
}
document.addEventListener('input', event => {
  state.inputs.push({id:event.target.id,value:event.target.value,
    trusted:event.isTrusted,at:Date.now()});
});
document.addEventListener('focusin', event => state.focus.push({
  id:event.target.id,at:Date.now()}));
document.addEventListener('keydown', event => state.keys.push({
  key:event.key,trusted:event.isTrusted,at:Date.now()}));
window.activityFixtureReady = () => {
  const node = document.createElement('div'); node.id='ready';
  node.textContent='Ready marker'; document.body.append(node); return true;
};`;

function html(theme: "light" | "dark", held = false) {
  const background = theme === "dark" ? "#18212b" : "#f5f7fa";
  const foreground = theme === "dark" ? "#ffffff" : "#15202b";
  return `<!doctype html><meta charset="utf-8"><title>Agent activity fixture</title>
<body style="margin:0;min-height:100vh;background:${background};color:${foreground}">
<button id="edge-top" style="position:fixed;top:0;left:calc(50% - 95px);
width:190px;height:32px">Top edge target</button>
<button id="edge-left" style="position:fixed;left:0;top:45%;width:85px;
height:42px">Left target</button>
<button id="edge-right" style="position:fixed;right:0;top:45%;width:85px;
height:42px">Right target</button>
<main style="padding:70px 110px;font:20px sans-serif">
<h1>Agent activity fixture</h1>
<p id="sentinel">Page content sentinel</p>
<p>${held ? "Navigation body available, response still held." : "Local visual fixture."}</p>
<label>Fixture text <input id="edit" aria-label="Fixture text"></label>
<button id="normal">Ordinary target</button>
<p id="status" role="status">Ready for controlled actions</p>
</main><script>${script}</script></body>`;
}

export async function startAgentActivityFixture() {
  new Script(script);
  const pending = new Map<string, Held>();
  const audit: Entry[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const route = Route.safeParse(url.pathname);
    const query = Query.safeParse(Object.fromEntries(url.searchParams));
    if (!route.success) return void response.writeHead(404).end();
    if (!query.success || request.method !== "GET") {
      return void response.writeHead(400).end();
    }
    const entry = { path: route.data, id: query.data.id };
    audit.push({ ...entry, event: "request", at: Date.now() });
    response.once("close", () => {
      audit.push({ ...entry, event: "close", at: Date.now() });
      if (pending.get(query.data.id)?.response === response) pending.delete(query.data.id);
    });
    response.setHeader("Cache-Control", "no-store");
    if (route.data === "/favicon.ico") return void response.writeHead(204).end();
    if (route.data === "/hold" || route.data === "/held-document") {
      if (pending.has(query.data.id)) return void response.writeHead(409).end();
      pending.set(query.data.id, { response, document: route.data === "/held-document" });
      if (route.data === "/held-document") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.write(html(query.data.theme, true));
      }
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html(query.data.theme));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return { origin: `http://127.0.0.1:${port}`,
    audit: () => audit.map(row => ({ ...row })),
    pending: (id: string) => pending.has(id),
    release: (id: string) => {
      const held = pending.get(id);
      if (!held) throw new Error(`No held activity response: ${id}.`);
      if (!held.document) {
        held.response.writeHead(200, { "Content-Type": "application/json" });
        held.response.end(JSON.stringify({ complete: id }));
      } else held.response.end();
    },
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
