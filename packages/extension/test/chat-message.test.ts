import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatMessageView } from "../src/chat/chat-message.js";

const assistant = { id: "assistant", role: "assistant" as const, text: "", files: [] };

describe("chat pending reply display", () => {
  it("shows a waiting indicator only for an active empty reply", () => {
    expect(
      renderToStaticMarkup(
        createElement(ChatMessageView, {
          message: assistant,
          pending: true,
        }),
      ),
    ).toContain('class="thinking"');
    expect(
      renderToStaticMarkup(
        createElement(ChatMessageView, {
          message: assistant,
          pending: false,
        }),
      ),
    ).toBe("");
  });

  it("preserves partial assistant content when generation stops", () => {
    const html = renderToStaticMarkup(
      createElement(ChatMessageView, {
        message: { ...assistant, text: "已收到的回复" },
        pending: false,
      }),
    );
    expect(html).toContain("已收到的回复");
    expect(html).not.toContain('class="thinking"');
  });

  it("keeps attachment-only user messages visible", () => {
    const html = renderToStaticMarkup(
      createElement(ChatMessageView, {
        message: { id: "user", role: "user", text: "", files: ["example.txt"] },
        pending: false,
      }),
    );
    expect(html).toContain("example.txt");
  });
});
