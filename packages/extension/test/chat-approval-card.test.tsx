import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ApprovalCard } from "../src/chat/approval-card.js";
import type { PanelTransport } from "../src/chat/panel-transport.js";

it("shows escaped model text alongside real action facts and collapsed details", () => {
  const html = renderToStaticMarkup(createElement(ApprovalCard, {
    request: { type: "approval", id: crypto.randomUUID(), name: "mie_computer",
      description: "Read only. <img src=x onerror=alert(1)>",
      details: JSON.stringify({ action: "key", keyboardButton: "a",
        modifiers: ["Control"], targetUrls: ["https://example.test/"], tabId: 42 }) },
    transport: { send: vi.fn() } as unknown as PanelTransport,
    locale: "en",
  }));
  expect(html).toContain("Press Ctrl+a.");
  expect(html).toContain("&lt;img");
  expect(html).not.toContain("<img");
  expect(html).toContain('<details class="action-details">');
  expect(html).not.toContain('<details open');
  expect(html.indexOf('class="approval-actions"')).toBeGreaterThan(html.indexOf('</details>'));
});
