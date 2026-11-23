import { describe, expect, it } from "vitest";
import { actionPreview } from "../src/chat/action-preview.js";
import { supportedLocales } from "../src/chat/locales.js";
const preview = (name: string, args: object, locale: "en" | "zh-CN" = "en") =>
  actionPreview(name, JSON.stringify(args), locale);

describe("natural language action facts", () => {
  it("keeps the actual shortcut and target visible without JSON", () => {
    const value = preview("mie_computer", { tabId: 7, action: "key",
      keyboardButton: "a", modifiers: ["Control"], targetUrls: ["https://example.test/"] });
    expect(value?.summary).toBe("Press Ctrl+a.");
    expect(value?.targets).toEqual(["https://example.test/"]);
    expect(JSON.stringify(value)).not.toContain("tabId");
    expect(preview("mie_computer", { action: "key", keyboardButton: " " })?.summary)
      .toBe("Press Space.");
    expect(preview("mie_computer", {
      action: "key", keyboardButton: "ArrowRight", holdMs: 120,
    })?.summary).toBe("Press ArrowRight (120 ms).");
  });

  it("distinguishes clearing, setting a value and unchecking", () => {
    expect(preview("mie_form_input", { clear: true })?.summary)
      .toBe("Clear the selected field.");
    expect(preview("mie_form_input", { value: false })?.summary)
      .toBe("Uncheck the selected box.");
    expect(preview("mie_form_input", { value: 0 })?.summary).toContain("“0”");
    expect(preview("mie_form_input", { value: "A\nB" })?.summary).toContain("A\nB");
  });

  it("includes click count, drag endpoints, scroll distance and wait duration", () => {
    expect(preview("mie_computer", { action: "click", coordinate: [10, 20],
      clickCount: 2 })?.summary).toBe("Click (10, 20) (2×).");
    expect(preview("mie_computer", { action: "drag", coordinate: [1, 2],
      toCoordinate: [3, 4] })?.summary).toBe("Drag from (1, 2) to (3, 4).");
    const scroll = preview("mie_computer", { action: "scroll", direction: "down",
      distance: 600, coordinate: [5, 6] });
    expect(scroll?.summary).toBe("Scroll down by 600 px.");
    expect(scroll?.position).toBe("At (5, 6).");
    expect(preview("mie_computer", { action: "wait", milliseconds: 500 })?.summary)
      .toBe("Wait 0.5 seconds.");
  });

  it("keeps navigation destinations and tab close counts", () => {
    expect(preview("mie_navigate", { url: "https://next.test/",
      targetUrls: ["https://old.test/"] })).toMatchObject({
        summary: "Go to https://next.test/.", targets: ["https://old.test/"],
      });
    expect(preview("mie_tabs_close", { tabIds: [1, 2] })?.summary)
      .toBe("Close tabs: 2.");
    expect(preview("mie_tabs_create", {})?.summary).toBe("Open a blank tab.");
  });

  it("uses account language and does not approve unrenderable operations", () => {
    expect(preview("mie_computer", { action: "key", keyboardButton: "Enter",
      modifiers: ["Control"] }, "zh-CN")?.summary).toBe("按下 Ctrl+Enter.");
    expect(actionPreview("mie_computer", "invalid", "en")).toBeUndefined();
    expect(preview("mie_computer", { action: "unknown" })).toBeUndefined();
    expect(preview("mie_computer", { action: "scroll" })).toBeUndefined();
    expect(preview("mie_form_input", { value: {} })).toBeUndefined();
  });

  it.each(supportedLocales)("renders localized facts without missing ICU variables: %s", (locale) => {
    const args = { action: "scroll", direction: "down", distance: 600 };
    const value = actionPreview("mie_computer", JSON.stringify(args), locale);
    expect(value?.summary).toContain("600");
    expect(value?.summary).not.toMatch(/mie\.|\{direction\}|\{distance\}/);
  });
});
