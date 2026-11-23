import { once } from "node:events";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { HeartbeatWatchdog } from "../src/heartbeat.js";
import { NativeMessagingTransport } from "../src/native-messaging.js";

function encodeNativeMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

describe("native messaging transport", () => {
  it("decodes partial length-prefixed messages", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new NativeMessagingTransport(input, output);
    const message = vi.fn();
    transport.on("message", message);
    transport.start();

    const encoded = encodeNativeMessage({ type: "heartbeat", timestamp: 1 });
    input.write(encoded.subarray(0, 3));
    expect(message).not.toHaveBeenCalled();
    input.write(encoded.subarray(3));
    await new Promise((resolve) => setImmediate(resolve));

    expect(message).toHaveBeenCalledWith({ type: "heartbeat", timestamp: 1 });
    transport.close();
  });

  it("encodes messages with a four-byte little-endian header", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new NativeMessagingTransport(input, output);
    transport.start();
    const dataPromise = once(output, "data");

    transport.send({ type: "tool_request", id: "1" });
    const [chunk] = (await dataPromise) as [Buffer];
    const bodyLength = chunk.readUInt32LE(0);

    expect(bodyLength).toBe(chunk.length - 4);
    expect(JSON.parse(chunk.subarray(4).toString("utf8"))).toEqual({
      type: "tool_request",
      id: "1",
    });
    transport.close();
  });

  it("reports malformed JSON and continues decoding", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new NativeMessagingTransport(input, output);
    const protocolError = vi.fn();
    const message = vi.fn();
    transport.on("protocolError", protocolError);
    transport.on("message", message);
    transport.start();

    const badBody = Buffer.from("{bad", "utf8");
    const header = Buffer.alloc(4);
    header.writeUInt32LE(badBody.length, 0);
    input.write(Buffer.concat([header, badBody]));
    input.write(encodeNativeMessage({ type: "heartbeat" }));
    await new Promise((resolve) => setImmediate(resolve));

    expect(protocolError).toHaveBeenCalledOnce();
    expect(message).toHaveBeenCalledWith({ type: "heartbeat" });
    transport.close();
  });
});

describe("heartbeat watchdog", () => {
  it("fires after sixty seconds without a heartbeat", () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const watchdog = new HeartbeatWatchdog(60_000, onTimeout);
    watchdog.start();

    vi.advanceTimersByTime(59_999);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_001);
    expect(onTimeout).toHaveBeenCalledOnce();

    watchdog.stop();
    vi.useRealTimers();
  });
});
