export type FeedbackCommand =
  | { kind: "move"; x: number; y: number }
  | { kind: "press"; x: number; y: number }
  | { kind: "activity" }
  | { kind: "operation"; busyUntil: number; recentUntil: number; revision: number }
  | { kind: "visibility"; hidden: boolean };

interface FeedbackState {
  version: number;
  host: HTMLElement;
  layer: HTMLElement;
  glow: HTMLElement;
  cursor: SVGSVGElement;
  label: HTMLElement;
  busyUntil: number;
  recentUntil: number;
  hiddenCount: number;
  position?: { x: number; y: number };
  idleTimer?: number;
}

// Evaluated in the page via toString(), so it must not reference module scope.
export function runFeedbackCommand(command: FeedbackCommand): number {
  const accent = "245, 158, 11";
  const idleMs = 3000;
  const tip = { x: 3, y: 2 };
  const key = Symbol.for("mie.visual-feedback");
  const hiddenKey = Symbol.for("mie.visual-feedback-hidden");
  const scope = window as unknown as Record<symbol, unknown>;
  const storedHidden = scope[hiddenKey] as
    { count: number; until: number; timer?: number } | undefined;
  const hiddenCount = storedHidden && storedHidden.until > Date.now()
    ? storedHidden.count : 0;

  const svgElement = (name: string, attributes: Record<string, string>) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [attribute, value] of Object.entries(attributes)) {
      element.setAttribute(attribute, value);
    }
    return element;
  };

  const create = (): FeedbackState => {
    const host = document.createElement("div");
    host.setAttribute("data-mie-overlay", "");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "all: initial; position: fixed; inset: 0; " +
      "pointer-events: none; z-index: 2147483647;";
    host.style.visibility = hiddenCount > 0 ? "hidden" : "visible";
    const root = host.attachShadow({ mode: "closed" });
    const layer = document.createElement("div");
    layer.style.cssText = "position: absolute; inset: 0; pointer-events: none;";
    const glow = document.createElement("div");
    glow.style.cssText = "position: absolute; inset: 0; opacity: 0; " +
      "transition: opacity 300ms ease; " +
      `box-shadow: inset 0 0 0 2px rgb(${accent}), ` +
      `inset 0 0 16px 4px rgba(${accent}, 0.5), ` +
      `inset 0 0 48px 12px rgba(${accent}, 0.18);`;
    const label = document.createElement("div");
    label.style.cssText = "position: absolute; top: 4px; left: 50%; " +
      "transform: translateX(-50%); padding: 6px 12px; border-radius: 0 0 8px 8px; " +
      "font: 600 12px/1.4 system-ui, sans-serif; color: #fff; background: #202020; " +
      "max-width: calc(100% - 32px); box-sizing: border-box; white-space: nowrap; " +
      "overflow: hidden; text-overflow: ellipsis; opacity: 0; " +
      `border: 1px solid rgb(${accent}); transition: opacity 300ms ease;`;
    label.textContent = "MIE 正在操作, 请勿干预";
    const cursor = svgElement("svg", {
      width: "24", height: "28", viewBox: "0 0 24 28",
    }) as SVGSVGElement;
    cursor.style.cssText = "position: absolute; left: 0; top: 0; opacity: 0; " +
      "filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.35)); " +
      "transition: opacity 300ms ease;";
    cursor.append(svgElement("path", {
      d: "M3 2 L3 21 L8 16.5 L11.5 24 L14.5 22.7 L11 15.3 L17.5 15.3 Z",
      fill: `rgb(${accent})`, stroke: "#ffffff", "stroke-width": "1.5",
      "stroke-linejoin": "round",
    }));
    layer.append(glow, cursor, label);
    root.append(layer);
    document.documentElement.append(host);
    return { version: 3, host, layer, glow, cursor, label,
      busyUntil: 0, recentUntil: 0, hiddenCount };
  };

  const render = (state: FeedbackState) => {
    const now = Date.now();
    const busy = state.busyUntil > now;
    const visible = busy || state.recentUntil > now;
    state.glow.style.opacity = visible ? "1" : "0";
    state.label.style.opacity = visible ? "1" : "0";
    state.label.textContent = busy ? "MIE 正在操作, 请勿干预" : "MIE 刚刚操作";
    state.cursor.style.opacity = visible && state.position ? "1" : "0";
    window.clearTimeout(state.idleTimer);
    if (visible) state.idleTimer = window.setTimeout(() => {
      if (busy) state.busyUntil = 0;
      else state.recentUntil = 0;
      render(state);
    }, Math.max(1, Math.min(busy ? 65_000 : idleMs,
      (busy ? state.busyUntil : state.recentUntil) - now + 1)));
  };

  const activate = (state: FeedbackState) => {
    state.recentUntil = Date.now() + idleMs;
    render(state);
  };

  const move = (state: FeedbackState, x: number, y: number): number => {
    const previous = state.position;
    const distance = previous ? Math.hypot(x - previous.x, y - previous.y) : 0;
    const visible = document.visibilityState === "visible";
    const duration = !previous || !visible || distance < 1
      ? 0 : Math.min(400, Math.max(120, Math.round(distance * 0.6)));
    state.cursor.style.transition = duration === 0
      ? "opacity 300ms ease"
      : `opacity 300ms ease, transform ${duration}ms cubic-bezier(0.2, 0.8, 0.2, 1)`;
    state.cursor.style.transform = `translate(${x - tip.x}px, ${y - tip.y}px)`;
    state.position = { x, y };
    activate(state);
    return duration;
  };

  const press = (state: FeedbackState, x: number, y: number) => {
    activate(state);
    if (document.visibilityState !== "visible") return;
    const ripple = document.createElement("div");
    ripple.style.cssText = "position: absolute; width: 36px; height: 36px; " +
      `left: ${x - 18}px; top: ${y - 18}px; border-radius: 50%; ` +
      `border: 2px solid rgba(${accent}, 0.9); ` +
      `background: rgba(${accent}, 0.25); box-sizing: border-box;`;
    state.layer.insertBefore(ripple, state.cursor);
    const animation = ripple.animate([
      { transform: "scale(0.3)", opacity: 1 },
      { transform: "scale(1.6)", opacity: 0 },
    ], { duration: 450, easing: "ease-out" });
    animation.onfinish = () => ripple.remove();
    animation.oncancel = () => ripple.remove();
  };

  if (command.kind === "operation") {
    const revisionKey = Symbol.for("mie.visual-feedback-revision");
    const previousRevision = scope[revisionKey];
    if (typeof previousRevision === "number" && command.revision < previousRevision) {
      return 0;
    }
    scope[revisionKey] = command.revision;
  }
  let existing = scope[key] as FeedbackState | undefined;
  if (command.kind === "visibility") {
    const nextHidden = Math.max(0, hiddenCount + (command.hidden ? 1 : -1));
    window.clearTimeout(storedHidden?.timer);
    const hidden = { count: nextHidden, until: Date.now() + 65_000,
      timer: undefined as number | undefined };
    scope[hiddenKey] = hidden;
    if (nextHidden) hidden.timer = window.setTimeout(() => {
      if (scope[hiddenKey] !== hidden) return;
      delete scope[hiddenKey];
      const current = scope[key] as FeedbackState | undefined;
      if (current) {
        current.hiddenCount = 0;
        current.host.style.visibility = "visible";
      }
    }, 65_000);
    if (existing) {
      existing.hiddenCount = nextHidden;
      existing.host.style.visibility = nextHidden > 0 ? "hidden" : "visible";
    }
    return 0;
  }
  if (!document.documentElement) return 0;
  if (existing && existing.version !== 3) {
    window.clearTimeout(existing.idleTimer);
    existing.host.remove();
    existing = undefined;
  }
  if (!existing && command.kind === "operation"
    && Math.max(command.busyUntil, command.recentUntil) <= Date.now()) return 0;
  const state = existing ?? create();
  scope[key] = state;
  if (!state.host.isConnected) document.documentElement.append(state.host);
  state.hiddenCount = hiddenCount;
  state.host.style.visibility = hiddenCount > 0 ? "hidden" : "visible";
  if (command.kind === "operation") {
    state.busyUntil = command.busyUntil;
    state.recentUntil = command.recentUntil;
    render(state);
    return 0;
  }
  if (command.kind === "move") return move(state, command.x, command.y);
  if (command.kind === "press") press(state, command.x, command.y);
  else activate(state);
  return 0;
}
