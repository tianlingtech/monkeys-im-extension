import { createServer } from "node:http";
import { Script } from "node:vm";
import { z } from "zod";

const script = `window.viewportFixture = {
  panel:'none',generation:0,
  async render(panel) {
    if (!['side','battle'].includes(panel)) throw new Error('Unknown panel');
    const generation=++this.generation;
    const canvas=document.createElement('canvas');canvas.width=1400;canvas.height=340;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle=panel==='side'?'#2764a5':'#6740a5';ctx.fillRect(0,0,1400,340);
    ctx.fillStyle='#fff';ctx.font='bold 70px sans-serif';ctx.fillText(panel.toUpperCase(),45,115);
    ctx.font='40px sans-serif';ctx.fillText('Synthetic PNG generation '+generation,45,200);
    for(let i=0;i<12;i++){ctx.fillStyle=i%2?'#8dd4df':'#f3c369';ctx.fillRect(50+i*105,260,72,40);}
    const image=new Image();image.alt=panel+' synthetic PNG';image.style.width='100%';
    image.style.height='auto';image.src=canvas.toDataURL('image/png');await image.decode();
    const row=document.createElement('div');row.id='row';row.className='row';
    const label=document.createElement('strong');label.textContent=panel+' actions generation '+generation;
    const button=document.createElement('button');button.id='fallback';button.textContent='SVG fallback';
    const second=document.createElement('button');second.textContent='PNG action';
    row.append(label,button,second);document.getElementById('panel').replaceChildren(image,row);
    this.panel=panel;return {panel,generation};
  },
  styleCycle(){const node=document.getElementById('fallback');
    const original=node.getAttribute('style');node.style.display='block';node.style.width='100%';
    const expanded=node.getBoundingClientRect().toJSON();
    if(original===null)node.removeAttribute('style');else node.setAttribute('style',original);
    return expanded;
  }
};`;
const html = `<!doctype html><meta charset="utf-8"><title>Viewport screenshot diagnostic</title>
<style>body{margin:0;background:#edf1f5;color:#132a42;font:18px sans-serif}
header{position:sticky;top:0;background:#fff;padding:14px;border-bottom:2px solid #2764a5}
.spacer{height:1350px;padding:30px}#panel{margin:0 24px;padding:18px;background:white}
.row{display:flex;gap:12px;align-items:center;background:#d7e7f8;min-height:70px;padding:16px}
.row strong{flex:1}.row button{padding:12px}@media(max-width:500px){#panel{margin:0 8px;padding:8px}
.row{flex-wrap:wrap}.row strong{flex-basis:100%}}</style>
<header>Viewport / region / scroll diagnostic, local synthetic data</header>
<section class="spacer"><h1>Long page</h1><p>Upper region</p></section>
<section id="panel"></section><section class="spacer">Lower region</section>
<script>${script}</script>`;

export async function viewportFixture() {
  new Script(script);
  const requests = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push({ at: Date.now(), method: request.method, path: url.pathname });
    if (request.method !== "GET" || url.search || !["/", "/favicon.ico"].includes(url.pathname)) {
      return void response.writeHead(404).end();
    }
    if (url.pathname === "/favicon.ico") return void response.writeHead(204).end();
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    response.end(html);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject); server.listen(0, "127.0.0.1", () => {
      server.off("error", reject); resolve();
    });
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return { origin: `http://127.0.0.1:${port}`, requests,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve()); server.closeAllConnections();
    }) };
}
