#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { z } from "zod";

import { cleanEnvironment, startEnvironment } from "./environment.js";
import { extractRef } from "./extract-ref.js";
import { SocketClient } from "./socket-client.js";

const TabIdSchema = z.object({ tabId: z.number().int().positive() });
const TabsContextSchema = z.object({
  tabs: z.array(
    z.object({
      tabId: z.number().int().positive(),
      url: z.string(),
      title: z.string(),
      active: z.boolean(),
    }),
  ),
});
const ContentSchema = z.object({ content: z.string() });
const ClickResultSchema = z.object({
  x: z.number(),
  y: z.number(),
  hit: z.object({
    backendNodeId: z.number().int().positive(),
    nodeName: z.string(),
    attributes: z.array(z.string()),
    obscured: z.boolean(),
  }),
});
const ScreenshotSchema = z.object({
  base64: z.string().min(1),
  mimeType: z.literal("image/png"),
  width: z.number().positive(),
  height: z.number().positive(),
});

async function main(): Promise<void> {
  let client: SocketClient | undefined;
  try {
    const pageUrl = testPageUrl();
    const environment = await startEnvironment();
    client = await SocketClient.connect(environment.socketPath);
    const created = TabIdSchema.parse(await client.request("tabs_create", {}));
    const context = TabsContextSchema.parse(
      await client.request("tabs_context", {}),
    );
    if (
      context.tabs.length !== 1 ||
      context.tabs[0]?.tabId !== created.tabId
    ) {
      throw new Error("tabs_context returned tabs outside the mie managed group.");
    }
    await client.request("navigate", {
      tabId: created.tabId,
      url: pageUrl,
      waitUntil: "load",
    });
    const before = ContentSchema.parse(
      await client.request("read_page", { tabId: created.tabId }),
    );
    if (!before.content.includes('textbox "Email"')) {
      throw new Error("read_page did not expose the labeled input textbox.");
    }
    const inputBackendNodeId = extractRef(before.content, "textbox", "Email");
    const inputClick = ClickResultSchema.parse(
      await client.request("computer", {
        action: "click",
        tabId: created.tabId,
        backendNodeId: inputBackendNodeId,
      }),
    );
    if (inputClick.hit.obscured) {
      throw new Error("The input UA shadow hit was reported as obscured.");
    }
    await client.request("computer", {
      action: "type",
      tabId: created.tabId,
      text: "hello@example.com",
    });
    const backendNodeId = extractRef(before.content, "button", "Increment");
    const clicked = await client.request("computer", {
      action: "click",
      tabId: created.tabId,
      backendNodeId,
    });
    const after = ContentSchema.parse(
      await client.request("read_page", { tabId: created.tabId }),
    );
    if (!after.content.includes("Count 1")) {
      throw new Error("The click effect was not visible in read_page output.");
    }
    const keyResult = await client.request("computer", {
      action: "key",
      tabId: created.tabId,
      key: "Enter",
    });
    const afterKey = ContentSchema.parse(
      await client.request("read_page", { tabId: created.tabId }),
    );
    if (!afterKey.content.includes("Count 2")) {
      throw new Error("The Enter key effect was not visible in read_page output.");
    }
    const screenshot = ScreenshotSchema.parse(
      await client.request("computer", {
        action: "screenshot",
        tabId: created.tabId,
      }),
    );
    await client.request("tabs_close", { tabIds: [created.tabId] });
    process.stdout.write(
      `${JSON.stringify({
        status: "PASS",
        clicked,
        inputClick,
        keyResult,
        managedTabs: context.tabs.length,
        screenshot: {
          bytes: Buffer.from(screenshot.base64, "base64").length,
          height: screenshot.height,
          width: screenshot.width,
        },
      })}\n`,
    );
  } finally {
    client?.close();
    await cleanEnvironment();
  }
}

function testPageUrl(): string {
  const fixturePath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../fixtures/test-page.html",
  );
  return pathToFileURL(fixturePath).href;
}


main().catch((error) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`E2E smoke failed: ${message}\n`);
  process.exitCode = 1;
});
