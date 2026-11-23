export interface ContentMatch {
  state: string;
  expected?: string;
  match?: string;
}

export function inspectNode(this: Element, comparison?: ContentMatch) {
  if (!(this instanceof Element) || !this.isConnected
    || this.ownerDocument !== document) return { error: "STALE_ELEMENT" };
  const identity = [this.getAttribute("name"), this.id,
    this.getAttribute("autocomplete"), this.getAttribute("aria-label")].join(" ");
  const sensitive = /password|passwd|secret|token|credential|api.?key/i.test(identity)
    || /credit.?card|cc-|otp|one-time/i.test(identity) || this.matches('input[type="password"],input[type="hidden"]');
  const safe = (text: string) => sensitive ? "[REDACTED]" : text.slice(0, 4000);
  const allowed = /^(title|role|id|name|type|maxlength|disabled|readonly|required)$/;
  const attrs = Object.fromEntries(Array.from(this.attributes)
    .filter(({ name }) => allowed.test(name) || /^(placeholder|aria-[\w-]+)$/.test(name))
    .slice(0, 40).map(({ name, value }) => [name,
      sensitive && !/^(role|type|maxlength|disabled|readonly|required)$/.test(name)
        && name !== "aria-disabled"
        ? "[REDACTED]" : value.slice(0, 1000)]));
  const clone = this.cloneNode(true) as Element;
  clone.querySelectorAll("input,textarea,select,[contenteditable],script,style")
    .forEach((node) => node.remove());
  const fullText = clone.textContent ?? "";
  const fullValue = "value" in this ? String(this.value) : null;
  const text = safe(fullText);
  const value = fullValue === null ? null : safe(fullValue);
  const compared = comparison?.state === "text" ? fullText : fullValue ?? "";
  const contentMatched = comparison !== undefined && !sensitive
    && (comparison.match === "contains" ? compared.includes(comparison.expected!)
      : compared === comparison.expected);
  const rect = this.getBoundingClientRect();
  const style = getComputedStyle(this);
  const styles = ["display", "visibility", "opacity", "overflow", "overflow-x",
    "overflow-y", "text-overflow", "white-space", "width", "height",
    "max-width", "max-height", "font-size", "line-height", "pointer-events"];
  const visible = this.checkVisibility({ checkOpacity: true,
    checkVisibilityCSS: true }) && rect.width > 0 && rect.height > 0;
  return { tag: this.tagName.toLowerCase(), role: this.getAttribute("role"),
    text, value, attrs, sensitive, attached: true, visible, contentMatched,
    textTruncated: fullText.length > 4000,
    valueTruncated: (fullValue?.length ?? 0) > 4000,
    enabled: !this.matches(":disabled")
      && this.getAttribute("aria-disabled") !== "true",
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left },
    computedStyle: Object.fromEntries(styles.map((key) =>
      [key, style.getPropertyValue(key)])),
    clientWidth: this.clientWidth, clientHeight: this.clientHeight,
    scrollWidth: this.scrollWidth, scrollHeight: this.scrollHeight,
  };
}
