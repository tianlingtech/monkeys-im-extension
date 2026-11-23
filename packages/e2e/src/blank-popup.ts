import type { BrowserContext, Page } from "playwright-core";
import { z } from "zod";

import type { SocketClient } from "./socket-client.js";

const TabsSchema = z.object({
  tabs: z.array(z.object({
    tabId: z.number().int().positive(),
    active: z.boolean(),
    url: z.string(),
  })),
});
const cases = ["open-empty-popup", "open-about-blank", "write-empty-popup"];

export async function verifyBlankPopups(
  context: BrowserContext,
  socket: SocketClient,
  fixtureUrl: string,
): Promise<void> {
  for (const scenario of cases) {
    const page = await context.newPage();
    let popup: Page | undefined;
    try {
      await page.goto(fixtureUrl);
      const { tabs: before } = TabsSchema.parse(
        await socket.request("tabs_context", {}),
      );
      if (before.find((tab) => tab.url === fixtureUrl)?.active !== false) {
        throw new Error("Blank popup source must be a background managed tab.");
      }
      const pageCount = context.pages().length;
      [popup] = await Promise.all([
        page.waitForEvent("popup", { timeout: 5_000 }),
        page.click(`#${scenario}`),
      ]);
      if (context.pages().length !== pageCount + 1 || await popup.opener() !== page) {
        throw new Error("Blank popup must appear once with its real opener.");
      }
      const expectedUrl = scenario === "write-empty-popup" ? fixtureUrl : "about:blank";
      await verifyBlankContent(popup, scenario, expectedUrl);
      const { tabs: after } = TabsSchema.parse(
        await socket.request("tabs_context", {}),
      );
      const previousIds = new Set(before.map((tab) => tab.tabId));
      const added = after.filter((tab) => !previousIds.has(tab.tabId));
      if (added.length !== 1 || added[0]?.url !== "about:blank") {
        throw new Error("Exactly one blank popup must enter the managed group.");
      }
      await closeBlankPopup(popup, socket, added[0].tabId, scenario);
      if (context.pages().length !== pageCount) {
        throw new Error("Closed blank popup remained in the browser context.");
      }
      process.stdout.write(`${JSON.stringify({ scenario, status: "PASS" })}\n`);
    } finally {
      await closePages([popup, page]);
    }
  }
}

async function verifyBlankContent(
  popup: Page,
  scenario: string,
  expectedUrl: string,
): Promise<void> {
  if (popup.url() !== expectedUrl) {
    throw new Error("Popup document URL did not match its creation mode.");
  }
  if (scenario === "write-empty-popup"
    && await popup.locator("#written").textContent() !== "Written without navigation") {
    throw new Error("The synchronously written popup document was lost.");
  }
  await popup.setContent('<input id="value"><button id="apply">Apply</button>'
    + '<p id="result">Idle</p><script>document.querySelector("#apply").onclick=()=>'
    + 'document.querySelector("#result").textContent='
    + 'document.querySelector("#value").value</script>');
  await popup.locator("#value").fill("Blank popup works");
  await popup.locator("#apply").click();
  if (await popup.locator("#result").textContent() !== "Blank popup works"
    || popup.url() !== expectedUrl) {
    throw new Error("Blank popup input and click did not work without navigation.");
  }
}

async function closeBlankPopup(
  popup: Page,
  socket: SocketClient,
  tabId: number,
  scenario: string,
): Promise<void> {
  await Promise.all([
    popup.waitForEvent("close", { timeout: 5_000 }),
    scenario === "open-about-blank"
      ? socket.request("tabs_close", { tabIds: [tabId] })
      : popup.close(),
  ]);
  const { tabs } = TabsSchema.parse(await socket.request("tabs_context", {}));
  if (tabs.some((tab) => tab.tabId === tabId)) {
    throw new Error("Closed blank popup remained in tabs_context.");
  }
}

async function closePages(pages: Array<Page | undefined>): Promise<void> {
  const results = await Promise.allSettled(pages.map(async (page) => {
    if (page && !page.isClosed()) await page.close();
  }));
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : []);
  if (errors.length > 0) {
    throw new AggregateError(errors, "Blank popup test cleanup failed.");
  }
}
