import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { events, exec } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";

function imageSize(bytes: Buffer, format: "png" | "jpeg") {
  if (format === "png") {
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  for (let offset = 2; offset + 8 < bytes.length;) {
    assert.equal(bytes[offset], 0xff);
    const marker = bytes[offset + 1]!;
    const length = bytes.readUInt16BE(offset + 2);
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      return [bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5)];
    }
    assert.ok(length >= 2);
    offset += 2 + length;
  }
  throw new Error("JPEG does not contain supported frame dimensions.");
}

async function captureImage(
  h: Harness, name: string, format: "png" | "jpeg",
  size: number[], args: Record<string, unknown>,
) {
  const result = z.object({ base64: z.string(), mimeType: z.string(),
    width: z.number(), height: z.number() })
    .parse(await h.raw("computer", { action: "screenshot", format, ...args }));
  assert.equal(result.mimeType, `image/${format}`);
  const bytes = Buffer.from(result.base64, "base64");
  const decoded = imageSize(bytes, format);
  const file = `${name}.${format === "jpeg" ? "jpg" : "png"}`;
  await writeFile(`${h.directory}/${file}`, bytes);
  h.evidence.push({ screenshot: file, expectedSize: size, decoded,
    wire: [result.width, result.height], bytes: bytes.length });
  assert.deepEqual(decoded, size);
  assert.deepEqual([result.width, result.height], decoded);
}

async function screenshots(h: Harness) {
  await h.raw("set_viewport", { width: 960, height: 720, deviceScaleFactor: 2 });
  try {
    await captureImage(h, "scaled-png", "png", [480, 360], { scale: 0.5 });
    await captureImage(h, "scaled-jpeg", "jpeg", [480, 360], {
      scale: 0.5, quality: 70,
    });
    const rect = z.object({ x: z.number(), y: z.number() }).parse(await exec(h,
      "return document.querySelector('#colors').getBoundingClientRect().toJSON();"));
    await captureImage(h, "clipped-colors", "png", [240, 160], {
      clip: { ...rect, width: 240, height: 160 },
    });
    for (const format of ["png", "jpeg"] as const) {
      await captureImage(h, `odd-clip-${format}`, format, [51, 41], {
        scale: 0.5, clip: { ...rect, width: 101, height: 81 },
      });
    }
    for (const args of [{ scale: 0 }, { scale: 1.1 }, { quality: 50 },
      { clip: { x: 950, y: 0, width: 20, height: 20 } }]) {
      await assert.rejects(h.raw("computer", { action: "screenshot", ...args }));
    }
  } finally {
    await h.raw("set_viewport", { reset: true });
  }
}

async function multipleClicks(h: Harness) {
  const backendNodeId = await h.ref("button", "Multi click target");
  await h.raw("computer", { action: "click", backendNodeId, clickCount: 2 });
  const double = await events(h);
  assert.deepEqual(double.filter(e => e.type === "click").map(e => e.detail), [1, 2]);
  assert.equal(double.filter(e => e.type === "dblclick").length, 1);
  assert.ok(double.every(e => e.trusted === true));
  await h.raw("computer", { action: "click", backendNodeId, clickCount: 3 });
  const triple = await events(h);
  assert.deepEqual(triple.filter(e => e.type === "click").slice(-3)
    .map(e => e.detail), [1, 2, 3]);
  await assert.rejects(h.raw("computer", {
    action: "click", backendNodeId, clickCount: 4,
  }));
}

async function center(h: Harness, role: string, label: string) {
  const value = await h.inspect(role, label);
  const rect = z.object({ x: z.number(), y: z.number(), width: z.number(),
    height: z.number() }).parse(value.rect);
  return [rect.x + rect.width / 2, rect.y + rect.height / 2];
}

async function drag(h: Harness) {
  const coordinate = await center(h, "button", "Drag source");
  const toCoordinate = await center(h, "group", "Drop target");
  await h.raw("computer", { action: "drag", coordinate, toCoordinate });
  const recorded = await events(h);
  assert.ok(recorded.some(e => e.type === "drag-start" && e.buttons === 1));
  assert.ok(recorded.some(e => e.type === "drag-move" && e.buttons === 1));
  assert.ok(recorded.some(e => e.type === "drag-end" && e.hit === true
    && e.buttons === 0));
  assert.ok(recorded.every(e => e.trusted === true));
  await assert.rejects(h.raw("computer", {
    action: "drag", coordinate, toCoordinate: [999999, 999999],
  }));
  await h.click("Multi click target");
  assert.equal((await events(h)).at(-1)?.buttons, 0);
  await h.screenshot("drag-events");
}

async function colorScheme(h: Harness) {
  const code = "return matchMedia('(prefers-color-scheme: dark)').matches;";
  const original = await exec(h, code);
  const other = await exec(h, code, { tabId: h.secondTab });
  try {
    await h.raw("set_viewport", { colorScheme: "dark" });
    await h.wait({ selector: "#theme", state: "text", expected: "dark" });
    assert.equal(await exec(h, code), true);
    assert.equal(await exec(h, code, { tabId: h.secondTab }), other);
    await h.screenshot("theme-dark");
    await h.raw("set_viewport", { colorScheme: "light" });
    await h.wait({ selector: "#theme", state: "text", expected: "light" });
    await h.screenshot("theme-light");
    await h.raw("set_viewport", { colorScheme: "no-preference" });
    await assert.rejects(h.raw("set_viewport", { colorScheme: "sepia" }));
    await assert.rejects(h.raw("set_viewport", { reset: true, colorScheme: "dark" }));
  } finally {
    await h.raw("set_viewport", { reset: true });
  }
  assert.equal(await exec(h, code), original);
  assert.equal(await exec(h, code, { tabId: h.secondTab }), other);
}

export const visualCases: readonly Case[] = [
  { name: "screenshot-formats-scale-clip", run: screenshots },
  { name: "click-count", run: multipleClicks },
  { name: "coordinate-drag", run: drag },
  { name: "color-scheme", run: colorScheme },
];
