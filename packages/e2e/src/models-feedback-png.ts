import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const distances = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return distances[0]! <= distances[1]! && distances[0]! <= distances[2]!
    ? a : distances[1]! <= distances[2]! ? b : c;
}

export function yellowTarget(bytes: Buffer) {
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assert.equal(bytes[24], 8, "Fixture PNG must use 8-bit channels.");
  assert.ok(bytes[25] === 2 || bytes[25] === 6, "Fixture PNG must be RGB/RGBA.");
  assert.equal(bytes[28], 0, "Fixture PNG must be non-interlaced.");
  const channels = bytes[25] === 6 ? 4 : 3;
  const chunks: Buffer[] = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    assert.ok(at + length + 12 <= bytes.length);
    if (bytes.toString("ascii", at + 4, at + 8) === "IDAT") {
      chunks.push(bytes.subarray(at + 8, at + 8 + length));
    }
    at += length + 12;
  }
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(chunks), {
    maxOutputLength: (stride + 1) * height,
  });
  assert.equal(raw.length, (stride + 1) * height);
  let previous = Buffer.alloc(stride);
  const points: number[] = [width, height, -1, -1, 0];
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    assert.ok(filter >= 0 && filter <= 4);
    const row = Buffer.alloc(stride);
    for (let x = 0; x < stride; x += 1) {
      const left = x < channels ? 0 : row[x - channels]!;
      const up = previous[x]!;
      const upperLeft = x < channels ? 0 : previous[x - channels]!;
      const predictor = [0, left, up, Math.floor((left + up) / 2),
        paeth(left, up, upperLeft)][filter]!;
      row[x] = (raw[y * (stride + 1) + 1 + x]! + predictor) & 255;
    }
    for (let x = 0; x < width; x += 1) {
      const at = x * channels;
      if (row[at]! > 245 && row[at + 1]! > 180 && row[at + 1]! < 245 &&
        row[at + 2]! < 160) {
        points[0] = Math.min(points[0]!, x); points[1] = Math.min(points[1]!, y);
        points[2] = Math.max(points[2]!, x); points[3] = Math.max(points[3]!, y);
        points[4] = points[4]! + 1;
      }
    }
    previous = row;
  }
  assert.ok(points[4]! > 100, "PNG must contain a distinct yellow target.");
  return { imagePoint: [(points[0]! + points[2]! + 1) / 2,
    (points[1]! + points[3]! + 1) / 2],
  bounds: points.slice(0, 4), pixelCount: points[4] };
}
