import { expect, it } from "vitest";
import type { CdpMessage } from "../src/relay/browser-model.js";
import { WorkerReplay } from "../src/relay/worker-replay.js";

function worker(id = "worker", parent = "page"): CdpMessage {
  return { method: "Target.attachedToTarget", sessionId: parent,
    params: { sessionId: id, targetInfo: { type: "worker", targetId: id } } };
}

it("holds cached workers until the last parent initialization reply is delivered", () => {
  const messages: CdpMessage[] = [];
  const replay = new WorkerReplay((m) => messages.push(m), (e) => { throw e; });
  const auto = replay.begin({ sessionId: "page", method: "Target.setAutoAttach" });
  const media = replay.begin({ sessionId: "page", method: "Emulation.setEmulatedMedia" });
  replay.send(worker(), true);
  messages.push({ id: 1, result: {} });
  auto();
  expect(messages).toHaveLength(1);
  messages.push({ id: 2, result: {} });
  media();
  expect(messages.map((m) => m.id ?? m.method))
    .toEqual([1, 2, "Target.attachedToTarget"]);
});

it("does not gate live attachments or wait for arbitrary page evaluation", () => {
  const messages: CdpMessage[] = [];
  const replay = new WorkerReplay((m) => messages.push(m), (e) => { throw e; });
  const evaluate = replay.begin({ sessionId: "page", method: "Runtime.evaluate" });
  replay.send(worker(), true);
  const setup = replay.begin({ sessionId: "page", method: "Runtime.enable" });
  replay.send(worker("live"));
  expect(messages).toHaveLength(2);
  setup();
  evaluate();
  expect(messages).toHaveLength(2);
});

it("drops detached subtrees and old connection buffers", () => {
  const messages: CdpMessage[] = [];
  const replay = new WorkerReplay((m) => messages.push(m), (e) => { throw e; });
  const setup = replay.begin({ sessionId: "page", method: "Runtime.enable" });
  replay.send(worker(), true);
  const nestedSetup = replay.begin({ sessionId: "worker", method: "Runtime.enable" });
  replay.send(worker("nested", "worker"), true);
  replay.send({ method: "Target.detachedFromTarget", params: { sessionId: "page" } });
  setup();
  nestedSetup();
  expect(messages.map((m) => m.method)).toEqual(["Target.detachedFromTarget"]);
  const later = replay.begin({ sessionId: "page", method: "Runtime.enable" });
  replay.send(worker("later"), true);
  replay.clear();
  later();
  expect(messages).toHaveLength(1);
});

it("fails explicitly on replay capacity instead of retaining unbounded workers", () => {
  const messages: CdpMessage[] = [];
  const errors: Error[] = [];
  const replay = new WorkerReplay((m) => messages.push(m), (e) => errors.push(e));
  const setup = replay.begin({ sessionId: "page", method: "Runtime.enable" });
  for (let i = 0; i < 129; i += 1) replay.send(worker(String(i)), true);
  setup();
  expect(errors).toHaveLength(1);
  expect(messages).toHaveLength(0);
});
