import { expect, it } from "vitest";
import { WorkerReplay } from "../src/relay/worker-replay.js";
import type { CdpMessage } from "../src/relay/browser-model.js";
const worker = (id: string, parent = "page"): CdpMessage => ({
  method: "Target.attachedToTarget", sessionId: parent,
  params: { sessionId: id, targetInfo: { type: "worker", targetId: id } },
});

it("isolates parent sessions and flushes cached children after an error reply", () => {
  const sent: CdpMessage[] = [];
  const gate = new WorkerReplay((m) => sent.push(m), (e) => { throw e; });
  const first = gate.begin({ sessionId: "page", method: "Page.enable" });
  const other = gate.begin({ sessionId: "other", method: "Runtime.enable" });
  gate.send(worker("a"), true);
  gate.send(worker("b", "other"), true);
  sent.push({ id: 1, sessionId: "other", error: { message: "fixture failure" } });
  other();
  expect(sent.map((m) => m.params?.sessionId ?? m.id)).toEqual([1, "b"]);
  sent.push({ id: 2, sessionId: "page", result: {} });
  first();
  expect(sent.map((m) => m.params?.sessionId ?? m.id)).toEqual([1, "b", 2, "a"]);
});

it("keeps new connection state independent of old completion callbacks", () => {
  const oldSent: CdpMessage[] = [];
  const freshSent: CdpMessage[] = [];
  const fail = (e: Error) => { throw e; };
  const old = new WorkerReplay((m) => oldSent.push(m), fail);
  const endOld = old.begin({ sessionId: "page", method: "Page.enable" });
  old.send(worker("old"), true);
  old.clear();
  const fresh = new WorkerReplay((m) => freshSent.push(m), fail);
  const endFresh = fresh.begin({ sessionId: "page", method: "Page.enable" });
  fresh.send(worker("fresh"), true);
  endOld();
  expect(oldSent).toEqual([]);
  expect(freshSent).toEqual([]);
  endFresh();
  expect(freshSent.map((m) => m.params?.sessionId)).toEqual(["fresh"]);
});

it("clears pending replay on oversized message and does not leak buffered workers", () => {
  const sent: CdpMessage[] = [];
  const errors: Error[] = [];
  const gate = new WorkerReplay((m) => sent.push(m), (e) => errors.push(e));
  const end = gate.begin({ sessionId: "page", method: "Page.enable" });
  gate.send(worker("valid"), true);
  const oversized = worker("large");
  oversized.params!.targetInfo = { type: "worker", targetId: "large", url: "x".repeat(20_000) };
  gate.send(oversized, true);
  end();
  expect(errors).toHaveLength(1);
  expect(sent).toEqual([]);
});
