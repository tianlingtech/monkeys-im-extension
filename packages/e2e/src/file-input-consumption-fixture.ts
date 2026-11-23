import { createServer } from "node:http";
import { Script } from "node:vm";
import { z } from "zod";

const Mode = z.enum(["keep", "change-clear", "async-clear", "input-clear",
  "change-remove", "change-replace", "change-mismatch", "early-clear",
  "early-mismatch"]);
const Query = z.object({ mode: Mode.default("keep") }).strict();

function html(mode: z.infer<typeof Mode>) {
  const script = `const mode = ${JSON.stringify(mode)};
    const input = document.getElementById('file');
    window.originalFileInput = input;
    const metadata = files => Array.from(files || [], file => ({
      name:file.name, size:file.size, type:file.type, lastModified:file.lastModified
    }));
    const state = { mode, events:[], deliveries:[], changed:false };
    window.fileConsumptionState = state;
    const render = () => {
      document.getElementById('events').textContent = JSON.stringify({ ...state,
        originalConnected:input.isConnected, originalFiles:metadata(input.files),
        currentFiles:metadata(document.getElementById('file')?.files) }, null, 2);
    };
    const changeControl = () => {
      if (mode === 'change-remove') input.remove();
      else if (mode === 'change-replace') input.replaceWith(input.cloneNode());
      else if (mode === 'change-mismatch' || mode === 'early-mismatch') {
        const replacement = new DataTransfer();
        replacement.items.add(new File(['different'], 'replacement.txt'));
        input.files = replacement.files;
      } else input.value = '';
      state.changed = true; render();
    };
    if (mode === 'early-clear' || mode === 'early-mismatch') {
      for (const type of ['input', 'change']) window.addEventListener(type, event => {
        if (event.target !== input) return;
        const files = metadata(input.files);
        state.events.push({type, trusted:event.isTrusted, files, at:Date.now()});
        if (type === 'input' && files.length) state.deliveries.push({type, files});
        changeControl(); event.stopImmediatePropagation(); render();
      }, true);
    }
    for (const type of ['input', 'change']) {
      input.addEventListener(type, event => {
        const files = metadata(input.files);
        state.events.push({type, trusted:event.isTrusted, files, at:Date.now()});
        const consumes = mode === 'input-clear' ? type === 'input' : type === 'change';
        if (consumes && files.length) state.deliveries.push({type, files});
        if (mode === 'input-clear' && type === 'input') changeControl();
        else if (type === 'change' && mode !== 'keep' && mode !== 'input-clear') {
          if (mode === 'async-clear') setTimeout(changeControl, 50);
          else changeControl();
        }
        render();
      });
    }
    window.fileConsumptionSnapshot = () => ({ ...state,
      originalConnected:input.isConnected, originalFiles:metadata(input.files),
      currentFiles:metadata(document.getElementById('file')?.files) });
    render();`;
  new Script(script);
  return `<!doctype html><meta charset="utf-8">
    <title>File input consumption</title><h1>File input consumption</h1>
    <p>Local metadata only. No upload endpoint.</p>
    <input id="file" type="file" aria-label="Fixture file" multiple>
    <pre id="events" role="status" aria-label="File events"></pre>
    <script>${script}</script>`;
}

export async function startFileInputConsumptionFixture() {
  const requests: { method: string; path: string }[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push({ method: request.method ?? "GET", path: url.pathname });
    if (url.pathname === "/favicon.ico") return void response.writeHead(204).end();
    if (url.pathname !== "/") return void response.writeHead(404).end();
    const query = Query.safeParse(Object.fromEntries(url.searchParams));
    if (request.method !== "GET" || !query.success) {
      return void response.writeHead(400).end();
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store" });
    response.end(html(query.data.mode));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject); resolve();
    });
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return { origin: `http://127.0.0.1:${port}`,
    audit: () => requests.map(row => ({ ...row })),
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
