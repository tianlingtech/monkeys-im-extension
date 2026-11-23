import { writeFile } from "node:fs/promises";
import { z } from "zod";
import type { WindowlessCdp } from "./windowless-cdp.js";

const snapshotExpression = `(() => {
  const state = window[Symbol.for('mie.visual-feedback')];
  const page = { at:Date.now(), url:location.href, readyState:document.readyState,
    width:innerWidth, height:innerHeight, dpr:devicePixelRatio,
    activeElement:document.activeElement?.id ?? null,
    hosts:document.querySelectorAll('[data-mie-overlay]').length };
  if (!state) return {...page, installed:false};
  const style = node => {
    if (!node) return null;
    const computed = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return { connected:node.isConnected, opacity:computed.opacity,
      visibility:computed.visibility, display:computed.display,
      pointerEvents:computed.pointerEvents, boxShadow:computed.boxShadow,
      border:computed.border, color:computed.color, background:computed.backgroundColor,
      rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height} };
  };
  return {...page, installed:true, version:state.version,
    busyUntil:state.busyUntil, recentUntil:state.recentUntil,
    hiddenCount:state.hiddenCount, labelText:state.label?.textContent ?? null,
    ariaHidden:state.host?.getAttribute('aria-hidden'),
    host:style(state.host), layer:style(state.layer), glow:style(state.glow),
    cursor:style(state.cursor), label:style(state.label)};
})()`;

export async function activitySnapshot(native: WindowlessCdp, sessionId: string) {
  return z.object({ at: z.number(), installed: z.boolean(), url: z.string(),
    width: z.number(), height: z.number(), dpr: z.number(), hosts: z.number(),
    activeElement: z.string().nullable(),
  }).passthrough().parse(await native.evaluate(sessionId, snapshotExpression));
}

export async function activityNativeScreenshot(native: WindowlessCdp,
  sessionId: string, path: string) {
  const raw = await native.send("Page.captureScreenshot", {
    format: "png", captureBeyondViewport: false,
  }, sessionId);
  const bytes = Buffer.from(z.string().parse(raw.data), "base64");
  await writeFile(path, bytes);
  return { path, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

export async function activityPageContent(native: WindowlessCdp, sessionId: string) {
  const ax = await native.send("Accessibility.getFullAXTree", {}, sessionId);
  const body = await native.evaluate(sessionId, `({text:document.body.innerText,
    focused:document.activeElement?.id ?? null, fixture:window.activityFixtureState})`);
  return { ax, body };
}
