import { CDP_VERSION, debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { OBSERVATION_DOMAINS, ownerKey,
  type ChildOwner, type ObservationKind } from "./child-source.js";

interface OwnerState extends ChildOwner {
  enabled: Set<ObservationKind>;
}
class ServiceTarget {
  public attached = false;
  public releasing = false;
  public readonly owners = new Map<string, OwnerState>();
  public tail: Promise<void> = Promise.resolve();
}

export class ServiceTargets {
  private readonly targets = new Map<string, ServiceTarget>();

  public constructor() {
    chrome.debugger.onDetach.addListener((source) => {
      if (source.targetId === undefined) return;
      const state = this.targets.get(source.targetId);
      if (state?.releasing) state.attached = false;
      else this.targets.delete(source.targetId);
    });
  }

  public async enable(owner: ChildOwner, kind: ObservationKind): Promise<void> {
    const id = owner.source.targetId;
    const target = this.targets.get(id) ?? new ServiceTarget();
    this.targets.set(id, target);
    const existing = target.owners.get(ownerKey(owner));
    const state = existing?.source === owner.source ? existing : {
      ...owner, enabled: new Set<ObservationKind>(),
    };
    target.owners.set(ownerKey(owner), state);
    await this.serial(target, async () => {
      this.assertCurrent(target, state);
      if (!target.attached) {
        await chrome.debugger.attach({ targetId: id }, CDP_VERSION);
        target.attached = true;
        this.assertCurrent(target, state);
      }
      if (state.enabled.has(kind)) return;
      state.enabled.add(kind);
      try {
        await debuggerManager.command({ targetId: id }, OBSERVATION_DOMAINS[kind]);
        this.assertCurrent(target, state);
      } catch (error) {
        state.enabled.delete(kind);
        throw error;
      }
    });
  }

  public sources(targetId: string, kind: ObservationKind): readonly ChildOwner[] {
    return [...(this.targets.get(targetId)?.owners.values() ?? [])]
      .filter((owner) => owner.enabled.has(kind));
  }

  public current(owner: ChildOwner, kind: ObservationKind): boolean {
    const target = this.targets.get(owner.source.targetId);
    const current = target?.owners.get(ownerKey(owner));
    return Boolean(target?.attached && current?.source === owner.source &&
      current.enabled.has(kind));
  }

  public async release(owner: ChildOwner): Promise<void> {
    const id = owner.source.targetId;
    const target = this.targets.get(id);
    if (!target) return;
    const current = target.owners.get(ownerKey(owner));
    if (current && current.source !== owner.source) return;
    target.owners.delete(ownerKey(owner));
    await this.serial(target, async () => {
      if (this.targets.get(id) !== target || target.owners.size > 0) return;
      if (target.attached) {
        target.releasing = true;
        try {
          await chrome.debugger.detach({ targetId: id });
          target.attached = false;
        } finally { target.releasing = false; }
      }
      if (this.targets.get(id) === target && target.owners.size === 0) {
        this.targets.delete(id);
      }
    });
  }

  private assertCurrent(target: ServiceTarget, owner: ChildOwner): void {
    if (this.targets.get(owner.source.targetId) !== target ||
      target.owners.get(ownerKey(owner))?.source !== owner.source) {
      throw new ToolError("TOOL_ERROR", "Service worker observation ended.");
    }
  }

  private async serial<T>(target: ServiceTarget, work: () => Promise<T>): Promise<T> {
    const result = target.tail.then(work);
    target.tail = result.then(() => undefined, () => undefined);
    return await result;
  }
}

export const serviceTargets = new ServiceTargets();
