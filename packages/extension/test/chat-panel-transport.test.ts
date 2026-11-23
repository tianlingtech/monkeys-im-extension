import { afterEach, expect, it, vi } from "vitest";
import { PanelTransport } from "../src/chat/panel-transport.js";

afterEach(() => vi.unstubAllGlobals());

it("announces disconnect explicitly so pending approval UI can be removed", () => {
  let disconnect!: () => void;
  const postMessage = vi.fn();
  const port = {
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: (callback: () => void) => { disconnect = callback; } },
    postMessage,
    disconnect: vi.fn(),
  };
  vi.stubGlobal("chrome", { runtime: { connect: () => port } });
  const transport = new PanelTransport();
  const events = vi.fn();
  transport.subscribe(events);
  disconnect();
  expect(events).toHaveBeenCalledWith({ type: "connection_closed" });
  transport.send({ type: "approve_action", id: crypto.randomUUID(), allowed: true });
  expect(postMessage).not.toHaveBeenCalled();
  transport.dispose();
});
