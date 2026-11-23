import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { exec } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";
import { yellowTarget } from "./models-feedback-png.js";

const Rect = z.object({ x: z.number(), y: z.number(),
  width: z.number().positive(), height: z.number().positive() });
const Shot = z.object({ base64: z.string(), mimeType: z.literal("image/png"),
  width: z.number().positive(), height: z.number().positive(),
  screenshotViewport: Rect });

async function mapping(h: Harness, dpr: number, scale: number, clipped: boolean) {
  await h.raw("set_viewport", { width: 960, height: 720, deviceScaleFactor: dpr });
  try {
    await exec(h, "window.scrollTo(0, 650); return true;");
    const rect = Rect.parse(await exec(h, `return document
      .getElementById('map-target').getBoundingClientRect().toJSON();`));
    const clip = clipped ? { x: rect.x - 21, y: rect.y - 17,
      width: 201, height: 151 } : undefined;
    const shot = Shot.parse(await h.raw("computer", {
      action: "screenshot", scale, ...(clip ? { clip } : {}),
    }));
    const name = `mapping-dpr${dpr}-scale${scale}-${clipped ? "clip" : "full"}`;
    const bytes = Buffer.from(shot.base64, "base64");
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.deepEqual([shot.width, shot.height],
      [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]);
    assert.deepEqual(shot.screenshotViewport,
      clip ?? { x: 0, y: 0, width: 960, height: 720 });
    await writeFile(`${h.directory}/${name}.png`, bytes);
    const region = shot.screenshotViewport;
    const detected = yellowTarget(bytes);
    const { imagePoint } = detected;
    const coordinate = [region.x + imagePoint[0]! * region.width / shot.width,
      region.y + imagePoint[1]! * region.height / shot.height];
    h.evidence.push({ name, dpr, scale, rect, viewport: region, imagePoint,
      detected, coordinate, dimensions: [shot.width, shot.height] });
    assert.ok(coordinate[0]! > rect.x && coordinate[0]! < rect.x + rect.width);
    assert.ok(coordinate[1]! > rect.y && coordinate[1]! < rect.y + rect.height);
    await h.raw("computer", { action: "click", coordinate });
    assert.equal(await exec(h, "return window.modelsState.hits;"), 1);
  } finally {
    await h.raw("set_viewport", { reset: true });
  }
}

export const modelsVisualCases: readonly Case[] = [1, 2].flatMap(dpr =>
  [1, 0.6].flatMap(scale => [false, true].map(clipped => ({
    name: `mapping-${dpr}-${scale}-${clipped ? "clip" : "full"}`,
    run: (h: Harness) => mapping(h, dpr, scale, clipped),
  }))));
