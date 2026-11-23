import { createServer } from "node:http";
import { z } from "zod";
import { Script } from "node:vm";
import { focusFixtureScript } from "./models-feedback-focus-fixture.js";

const Route = z.enum(["/", "/frame", "/nested", "/api/probe", "/favicon.ico",
  "/react.js", "/focus.js"]);
const page = `<!doctype html><meta charset="utf-8">
<title>Models feedback fixture</title>
<script src="/focus.js"></script>
<style>
body { font: 18px sans-serif; margin: 24px; }
input, textarea, [contenteditable] { display: block; margin: 8px; padding: 8px; }
#map-target { position: absolute; top: 900px; left: 220px;
  width: 140px; height: 80px; background: #ffd600; }
#spacer { height: 1200px; } iframe { width: 450px; height: 160px; }
</style>
<h1>Models feedback</h1>
<input id="input" aria-label="Native input">
<textarea id="textarea" aria-label="Controlled textarea">hi</textarea>
<div id="editable" role="textbox" aria-label="Controlled editable"
 contenteditable="true">hi</div>
<input id="readonly" aria-label="Readonly input" readonly value="protected">
<input id="disabled" aria-label="Disabled input" disabled value="protected">
<div id="plain" tabindex="0">Noneditable focus target</div>
<button id="render">Render controlled state</button>
<button id="negative">Local action</button><button id="positive">Send probe</button>
<button id="schedule">Schedule delayed target</button>
<output id="status" role="status" aria-label="Action status">Ready</output>
<div id="delayed"></div>
<iframe title="Input frame" src="/frame"></iframe>
<button id="map-target">Mapping target</button><div id="spacer"></div>
<div id="react-root"></div><script src="/react.js"></script>
<script>
const state = { textarea: 'hi', editable: 'hi', hits: 0 };
window.modelsState = state;
window.modelsEvents = [];
for (const id of ['input', 'textarea', 'editable']) {
  document.getElementById(id).addEventListener('input', event => {
    state[id] = id === 'editable' ? event.target.textContent : event.target.value;
    window.modelsEvents.push({ id, type: event.type, trusted: event.isTrusted });
  });
}
document.getElementById('render').onclick = () => {
  document.getElementById('textarea').value = state.textarea;
  document.getElementById('editable').textContent = state.editable;
};
document.getElementById('negative').onclick = () => {
  document.getElementById('status').textContent = 'Local complete';
};
document.getElementById('positive').onclick = async () => {
  try {
    const response = await fetch('/api/probe');
    if (!response.ok) throw new Error('Probe HTTP ' + response.status);
    document.getElementById('status').textContent = 'Probe complete';
  } catch (error) {
    document.getElementById('status').textContent = 'Probe failed: ' + String(error);
    console.error(error);
  }
};
document.getElementById('schedule').onclick = () => setTimeout(() => {
  document.getElementById('delayed').innerHTML =
    '<button>Delayed target</button>';
}, 400);
document.getElementById('map-target').onclick = () => { state.hits += 1; };
</script>`;
const frame = `<!doctype html><title>Input frame</title>
<script src="/focus.js"></script>
<input aria-label="Frame input" id="frame-input">
<textarea aria-label="Frame textarea">hi</textarea>`;

export async function startModelsFeedbackFixture(reactBundle = "") {
  new Script(focusFixtureScript);
  const requests: { path: string; at: number }[] = [];
  let frameOrigin = "";
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = Route.safeParse(url.pathname);
    if (!path.success) return void response.writeHead(404).end();
    if (request.method !== "GET" || url.search) {
      return void response.writeHead(400).end();
    }
    requests.push({ path: path.data, at: Date.now() });
    response.setHeader("Cache-Control", "no-store");
    if (path.data === "/focus.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      return void response.end(focusFixtureScript);
    }
    if (path.data === "/react.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      return void response.end(reactBundle);
    }
    if (path.data === "/favicon.ico") return void response.writeHead(204).end();
    if (path.data === "/api/probe") {
      response.writeHead(200, { "Content-Type": "application/json" });
      return void response.end(JSON.stringify({ received: true }));
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (path.data === "/nested") {
      return void response.end(`<!doctype html><title>Nested frame host</title>
        <script src="/focus.js"></script>
        <iframe title="Nested input frame" src="${frameOrigin}/frame"></iframe>`);
    }
    response.end(path.data === "/frame" ? frame : page);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  frameOrigin = `http://127.0.0.1:${port}`;
  return {
    origin: `http://127.0.0.1:${port}`,
    audit: () => requests.slice(),
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
