#!/usr/bin/env node

import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright-core";
import { z } from "zod";

import {
  cleanEnvironment,
  readCdpEndpoint,
  startEnvironment,
} from "./environment.js";
import { SocketClient } from "./socket-client.js";
import {
  DOWNLOAD_REPORT, startFixtureServer, type FixtureServer,
} from "./fixture-server.js";
import { ObservedCdpTransport } from "./observed-cdp-transport.js";
import { verifyBlankPopups } from "./blank-popup.js";

const TabsContextSchema = z.object({
  tabs: z.array(
    z.object({
      tabId: z.number().int().positive(),
      url: z.string(),
      active: z.boolean(),
    }),
  ),
});
const TabIdSchema = z.object({ tabId: z.number().int().positive() });

interface ScenarioResult {
  scenario: string;
  status: "PASS" | "FAIL";
  detail?: string;
}

async function main(): Promise<void> {
  let browser: Browser | undefined;
  let socket: SocketClient | undefined;
  let fixtureServer: FixtureServer | undefined;
  let transport: ObservedCdpTransport | undefined;
  try {
    fixtureServer = await startFixtureServer();
    const environment = await startEnvironment();
    socket = await SocketClient.connect(environment.socketPath);
    await verifyHttpEnvironment(socket, fixtureServer.port);
    const endpoint = await readCdpEndpoint(environment.cdpEndpointPath);
    transport = await ObservedCdpTransport.connect(endpoint.wsEndpoint);
    browser = await chromium.connectOverCDP(transport);
    const context = requireContext(browser);
    await verifyPageFlow(context);
    await verifyCachedBrowserVersion(endpoint.httpEndpoint);
    await verifyBadToken(endpoint.httpEndpoint);
    await verifySecondConnectionRejected(endpoint.httpEndpoint);
    await verifyWindowOpenPopup(context, socket);
    await verifyTargetBlankPopup(context, socket);
    await verifyBlankPopups(context, socket, testPageUrl());
    const scenarios = await verifyCompatibility(context, transport, fixtureServer.port);
    await verifyCrossProtocolFlow(context, socket);
    await verifyDownload(context, fixtureServer.port, environment.tempRoot);
    await browser.close();
    browser = undefined;
    const reconnected = await chromium.connectOverCDP(endpoint.httpEndpoint);
    await reconnected.close();
    process.stdout.write(
      `${JSON.stringify({
        status: scenarios.some(({ status }) => status === "FAIL") ? "FAIL" : "PASS",
        scenarios,
        cdpEndpointPath: environment.cdpEndpointPath,
      })}\n`,
    );
    if (scenarios.some(({ status }) => status === "FAIL")) {
      throw new Error("Playwright compatibility scenarios failed.");
    }
  } finally {
    socket?.close();
    await cleanupResources([
      async () => { await browser?.close(); },
      async () => { transport?.close(); },
      cleanEnvironment,
      async () => { await fixtureServer?.close(); },
    ]);
  }
}

async function verifyDownload(
  context: BrowserContext,
  port: number,
  tempRoot: string,
): Promise<void> {
  const page = await context.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/compat-page.html`);
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 5_000 }),
      page.click("#download"),
    ]);
    if (download.suggestedFilename() !== "report.txt") {
      throw new Error(`Unexpected download filename: ${download.suggestedFilename()}`);
    }
    if (download.url() !== `http://127.0.0.1:${port}/download/report.txt`) {
      throw new Error(`Unexpected download URL: ${download.url()}`);
    }
    const failure = await new Promise<string | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Download completion was not reported within 5000ms."));
      }, 5_000);
      void download.failure().then(resolve, reject).finally(() => clearTimeout(timer));
    });
    if (failure !== null) {
      throw new Error(`The fixture download failed: ${failure}`);
    }
    const defaultPath = path.join(tempRoot, "downloads", "report.txt");
    if (await readFile(defaultPath, "utf8") !== DOWNLOAD_REPORT) {
      throw new Error("Downloaded report did not match the fixture body.");
    }
    process.stdout.write(`${JSON.stringify({
      scenario: "download", status: "PASS", defaultDownloadPath: defaultPath,
      suggestedFilename: download.suggestedFilename(), url: download.url(),
    })}\n`);
  } finally {
    await page.close();
  }
}

async function verifyHttpEnvironment(
  socket: SocketClient,
  port: number,
): Promise<void> {
  const { tabId } = TabIdSchema.parse(await socket.request("tabs_create", {}));
  const started = Date.now();
  try {
    await socket.request("navigate", {
      tabId, url: `http://127.0.0.1:${port}/`, waitUntil: "load",
    }, 10_000);
    process.stdout.write(`${JSON.stringify({
      httpSelfCheck: "PASS", elapsedMs: Date.now() - started,
    })}\n`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stdout.write(`${JSON.stringify({
      httpSelfCheck: "FAIL", elapsedMs: Date.now() - started, detail,
    })}\n`);
    throw new Error(
      "HTTP self-check failed within its 10s budget. " +
      "See README.md, 全自动 E2E, for macOS Local Network permission setup. " +
      detail,
      { cause: error },
    );
  } finally {
    await socket.request("tabs_close", { tabIds: [tabId] });
  }
}

async function cleanupResources(cleanups: Array<() => Promise<void>>): Promise<void> {
  const errors: unknown[] = [];
  for (const cleanup of cleanups) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, "CDP E2E resource cleanup failed.");
  }
}

async function verifyCompatibility(
  context: BrowserContext,
  transport: ObservedCdpTransport,
  port: number,
): Promise<ScenarioResult[]> {
  const base = `http://127.0.0.1:${port}`;
  const checks = [
    { scenario: "cookies", run: async () => await verifyCookies(context, base) },
    {
      scenario: "cross-site-iframe",
      run: async () => await verifyCrossSiteFrame(context, transport, base, port),
    },
    { scenario: "route", run: async () => await verifyRouteFulfill(context, base) },
  ];
  const results: ScenarioResult[] = [];
  for (const { scenario, run } of checks) {
    let result: ScenarioResult;
    try {
      await run();
      result = { scenario, status: "PASS" };
    } catch (error) {
      result = {
        scenario, status: "FAIL",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    results.push(result);
  }
  return results;
}

async function verifyCookies(context: BrowserContext, base: string): Promise<void> {
  const page = await context.newPage();
  try {
    if ((await context.cookies()).length !== 0) {
      throw new Error("Isolated context must initially have no cookies.");
    }
    await context.addCookies([{ name: "mie", value: "1", url: base }]);
    await page.goto(`${base}/compat-page.html`);
    if (!(await page.locator("#cookie").textContent())?.includes("mie=1")) {
      throw new Error("document.cookie did not contain mie=1.");
    }
    const cookies = await context.cookies();
    if (!cookies.some(({ name, value }) => name === "mie" && value === "1")) {
      throw new Error("context.cookies() did not contain mie=1.");
    }
    await context.clearCookies();
    if ((await context.cookies()).length !== 0) {
      throw new Error("context.cookies() was not empty after clearCookies().");
    }
    await page.reload();
    if (await page.locator("#cookie").textContent() !== "") {
      throw new Error("document.cookie was not empty after clearCookies().");
    }
  } finally {
    await page.close();
  }
}

async function verifyCrossSiteFrame(
  context: BrowserContext,
  transport: ObservedCdpTransport,
  base: string,
  port: number,
): Promise<void> {
  const page = await context.newPage();
  const before = transport.childAttachments.length;
  try {
    await page.goto(`${base}/compat-page.html?framePort=${port}`);
    const frame = page.frames().find((candidate) => {
      return candidate.url().startsWith(`http://localhost:${port}/`);
    });
    if (!frame) {
      throw new Error("Cross-site localhost frame was not found.");
    }
    const locator = page.frameLocator("#frame");
    if (await locator.locator("#frame-text").textContent() !== "idle") {
      throw new Error("Cross-site frame did not start idle.");
    }
    await locator.locator("#frame-button").click();
    if (await locator.locator("#frame-text").textContent() !== "clicked") {
      throw new Error("Cross-site frame click did not update its text.");
    }
    const attachments = transport.childAttachments.slice(before);
    if (attachments.length === 0) {
      throw new Error("No iframe child-session Target.attachedToTarget was observed.");
    }
    process.stdout.write(`${JSON.stringify({
      iframeUrl: frame.url(), iframeChildAttachments: attachments,
    })}\n`);
  } finally {
    await page.close();
  }
}

async function verifyRouteFulfill(
  context: BrowserContext,
  base: string,
): Promise<void> {
  const page = await context.newPage();
  try {
    await page.goto(`${base}/compat-page.html`);
    await clickFetchAndVerify(page, "server");
    await page.route("**/api/data", async (route) => {
      await route.fulfill({ json: { source: "mock" } });
    });
    await clickFetchAndVerify(page, "mock");
    await page.unroute("**/api/data");
    await clickFetchAndVerify(page, "server");
  } finally {
    await page.close();
  }
}

async function clickFetchAndVerify(page: Page, expected: string): Promise<void> {
  await page.click("#fetch");
  await page.locator("#result").filter({ hasText: new RegExp(`^${expected}$`) })
    .waitFor();
}

function requireContext(browser: Browser): BrowserContext {
  const context = browser.contexts()[0];
  if (!context) {
    throw new Error("CDP browser did not expose a default context.");
  }
  return context;
}

async function verifyPageFlow(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  await page.goto(testPageUrl());
  await page.click("#increment");
  const count = await page.textContent("#count");
  if (count !== "Count 1") {
    throw new Error(`Unexpected count after Playwright click: ${count}`);
  }
  await page.close();
}

async function verifyWindowOpenPopup(
  context: BrowserContext,
  socket: SocketClient,
): Promise<void> {
  const page = await context.newPage();
  await page.goto(testPageUrl());
  await verifyBackgroundPage(socket, page);
  const beforeCount = context.pages().length;
  const [popup] = await Promise.all([
    page.waitForEvent("popup", { timeout: 5_000 }),
    page.click("#open-popup"),
  ]);
  await waitFor(() => context.pages().length === beforeCount + 1);
  await popup.waitForFunction(() => document.readyState === "complete");
  await popup.goto(`${testPageUrl()}#window-open-popup`, { waitUntil: "commit" });
  await popup.click("#increment");
  const count = await popup.textContent("#count");
  if (count !== "Count 1") {
    throw new Error(`Unexpected window.open popup count: ${count}`);
  }
  await tabIdForPage(socket, popup);
  await popup.close();
  await waitFor(() => context.pages().length === beforeCount);
  await page.close();
}

async function verifyTargetBlankPopup(
  context: BrowserContext,
  socket: SocketClient,
): Promise<void> {
  const page = await context.newPage();
  await page.goto(testPageUrl());
  await verifyBackgroundPage(socket, page);
  const beforeCount = context.pages().length;
  const [popup] = await Promise.all([
    page.waitForEvent("popup", { timeout: 5_000 }),
    page.click("#open-blank"),
  ]);
  await waitFor(() => context.pages().length === beforeCount + 1);
  await popup.waitForFunction(() => document.readyState === "complete");
  await popup.goto(`${testPageUrl()}#target-blank-popup`, { waitUntil: "commit" });
  await popup.click("#increment");
  const count = await popup.textContent("#count");
  if (count !== "Count 1") {
    throw new Error(`Unexpected target=_blank popup count: ${count}`);
  }
  const tabId = await tabIdForPage(socket, popup);
  await socket.request("tabs_close", { tabIds: [tabId] });
  await waitFor(() => popup.isClosed());
  await waitFor(() => context.pages().length === beforeCount);
  await page.close();
}

async function verifyBadToken(httpEndpoint: string): Promise<void> {
  const url = new URL(httpEndpoint);
  url.pathname = "/wrong/json/version";
  const response = await fetch(url);
  const body = await response.text();
  if (response.status !== 404 || body !== "") {
    throw new Error("Bad token response was distinguishable from a missing path.");
  }
}

async function verifyCachedBrowserVersion(httpEndpoint: string): Promise<void> {
  const response = await fetch(`${httpEndpoint}/json/version`);
  const payload = z.object({ Browser: z.string().min(1) }).parse(
    await response.json(),
  );
  if (payload.Browser === "Chrome/mie-relay") {
    throw new Error("Relay did not cache the real browser product.");
  }
}

async function verifySecondConnectionRejected(httpEndpoint: string): Promise<void> {
  let connected: Browser | undefined;
  try {
    connected = await chromium.connectOverCDP(httpEndpoint);
  } catch {
    return;
  }
  await connected.close();
  throw new Error("A second Playwright connection unexpectedly succeeded.");
}

async function verifyCrossProtocolFlow(
  context: BrowserContext,
  socket: SocketClient,
): Promise<void> {
  const playwrightPage = await context.newPage();
  await playwrightPage.goto(testPageUrl());
  const beforeCount = context.pages().length;
  const socketTab = TabIdSchema.parse(await socket.request("tabs_create", {}));
  await waitFor(() => context.pages().length === beforeCount + 1);
  const playwrightTabId = await tabIdForPage(socket, playwrightPage);
  await socket.request("tabs_close", { tabIds: [playwrightTabId] });
  await waitFor(() => playwrightPage.isClosed());
  await socket.request("tabs_close", { tabIds: [socketTab.tabId] });
}

async function verifyBackgroundPage(socket: SocketClient, page: Page): Promise<void> {
  const { tabs } = TabsContextSchema.parse(await socket.request("tabs_context", {}));
  const tab = tabs.find(({ url }) => url === page.url());
  if (!tab || tab.active) {
    throw new Error("Popup opener must be a background managed tab.");
  }
}

async function tabIdForPage(
  socket: SocketClient,
  page: Page,
): Promise<number> {
  const context = TabsContextSchema.parse(
    await socket.request("tabs_context", {}),
  );
  const tab = context.tabs.find(({ url }) => url === page.url());
  if (!tab) {
    throw new Error(`Managed tab was not found for page URL: ${page.url()}`);
  }
  return tab.tabId;
}

function testPageUrl(): string {
  const fixturePath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../fixtures/test-page.html",
  );
  return pathToFileURL(fixturePath).href;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("Condition was not met before timeout.");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`CDP E2E failed: ${message}\n`);
  process.exitCode = 1;
});
