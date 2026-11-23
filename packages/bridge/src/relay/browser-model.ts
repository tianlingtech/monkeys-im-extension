import { z } from "zod";

import type {
  CdpCommandFrame,
  CdpEventFrame,
} from "@mie/tool-defs/native-protocol";

export interface CdpMessage {
  error?: { message: string };
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  sessionId?: string;
}

export type SendExtensionCommand = (
  command: CdpCommandFrame["command"],
  params: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

interface TabRecord {
  active?: boolean;
  id: number;
  title?: string;
  url?: string;
}

interface TabSession {
  childSessions: Set<string>;
  sessionId: string;
  tabId: number;
  targetInfo: Record<string, unknown> & { targetId: string };
}

const InitialTabsSchema = z.object({
  tabs: z.array(
    z.object({
      tabId: z.number().int().positive(),
      active: z.boolean().optional(),
      title: z.string().optional(),
      url: z.string().optional(),
    }),
  ),
});
const TabSchema = z
  .object({
    id: z.number().int().positive(),
    active: z.boolean().optional(),
    title: z.string().optional(),
    url: z.string().optional(),
  })
  .passthrough();
const TargetInfoResultSchema = z.object({
  targetInfo: z
    .object({
      targetId: z.string().min(1),
      attached: z.boolean().optional(),
      title: z.string().optional(),
      type: z.string().optional(),
      url: z.string().optional(),
    })
    .passthrough(),
});
const BrowserVersionSchema = z
  .object({
    product: z.string().min(1),
    userAgent: z.string().min(1),
  })
  .passthrough();
const UserAgentResultSchema = z.object({
  result: z.object({ value: z.string().min(1) }),
});

export class BrowserModel {
  private readonly knownTabs = new Map<number, TabRecord>();
  private readonly tabSessions = new Map<number, TabSession>();
  private readonly attachingTabs = new Map<number, Promise<TabSession>>();
  private autoAttach = false;
  private browserVersionPromise: Promise<void> | undefined;
  private nextSessionId = 1;

  public constructor(
    private readonly sendToExtension: SendExtensionCommand,
    private readonly sendToClient: (message: CdpMessage, replayed?: boolean) => void,
    private readonly reportError: (error: unknown) => void,
    private browserVersion: Record<string, unknown> | undefined,
    private readonly cacheBrowserVersion: (
      version: Record<string, unknown>,
    ) => void,
  ) {}

  public initialize(payload: Record<string, unknown>): void {
    const { tabs } = InitialTabsSchema.parse(payload);
    this.knownTabs.clear();
    for (const tab of tabs) {
      this.knownTabs.set(tab.tabId, { ...tab, id: tab.tabId });
    }
  }

  public async enableAutoAttach(): Promise<void> {
    this.autoAttach = true;
    await Promise.all(
      [...this.knownTabs.keys()].map(async (tabId) => {
        await this.attachKnownTab(tabId);
      }),
    );
    await this.refreshBrowserVersion();
  }

  public async createTarget(
    url: string | undefined,
  ): Promise<{ targetId: string }> {
    const tab = TabSchema.parse(
      await this.sendToExtension("chrome.tabs.create", {
        createProperties: { url },
      }),
    );
    this.knownTabs.set(tab.id, tab);
    const session = await this.attachTab(tab.id);
    return { targetId: session.targetInfo.targetId };
  }

  public async closeTarget(
    targetId: string | undefined,
  ): Promise<{ success: boolean }> {
    const session = targetId
      ? this.findSession((candidate) => {
          return candidate.targetInfo.targetId === targetId;
        })
      : undefined;
    if (!session) {
      return { success: false };
    }
    await this.sendToExtension("chrome.tabs.remove", {
      tabIds: [session.tabId],
    });
    return { success: true };
  }

  public getTargetInfo(
    sessionId: string | undefined,
    targetId: string | undefined,
  ): Record<string, unknown> | undefined {
    if (sessionId) {
      return this.findSession((session) => session.sessionId === sessionId)
        ?.targetInfo;
    }
    if (targetId) {
      return this.findSession((session) => {
        return session.targetInfo.targetId === targetId;
      })?.targetInfo;
    }
    return undefined;
  }

  public async getBrowserVersion(): Promise<Record<string, unknown>> {
    return this.browserVersion ?? placeholderVersion();
  }

  public async sendBrowserCommand(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const session = this.tabSessions.values().next().value as
      | TabSession
      | undefined;
    if (!session) {
      throw new Error(`No attached tab for browser command: ${method}`);
    }
    return await this.sendToExtension("chrome.debugger.sendCommand", {
      target: { tabId: session.tabId, browser: true },
      method,
      params,
    });
  }

  public async sendCommand(
    sessionId: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const relaySession = this.findSession((session) => {
      return session.sessionId === sessionId;
    });
    const childSession = relaySession
      ? undefined
      : this.findSession((session) => session.childSessions.has(sessionId));
    const session = relaySession ?? childSession;
    if (!session) {
      throw new Error(`No tab found for sessionId: ${sessionId}`);
    }
    return await this.sendToExtension("chrome.debugger.sendCommand", {
      target: {
        tabId: session.tabId,
        ...(childSession ? { sessionId } : {}),
      },
      method,
      params,
    });
  }

  public async onTabCreated(tabValue: unknown): Promise<void> {
    const tab = TabSchema.parse(tabValue);
    this.knownTabs.set(tab.id, tab);
    if (this.autoAttach) {
      await this.attachKnownTab(tab.id);
    }
  }

  public onTabRemoved(tabId: number): void {
    this.knownTabs.delete(tabId);
    this.attachingTabs.delete(tabId);
    this.detachTab(tabId);
  }

  public onDebuggerDetach(tabId: number): void {
    this.detachTab(tabId);
  }

  public onDebuggerEvent(
    source: { sessionId?: string; tabId: number },
    method: string,
    params: Record<string, unknown>,
    replayed = false,
  ): void {
    const session = this.tabSessions.get(source.tabId);
    if (!session) {
      return;
    }
    if (method === "Page.downloadWillBegin" || method === "Page.downloadProgress") {
      this.sendToClient({ method: method.replace("Page.", "Browser."), params });
      return;
    }
    const childId = typeof params.sessionId === "string" ? params.sessionId : undefined;
    if (method === "Target.attachedToTarget" && childId) {
      session.childSessions.add(childId);
    } else if (method === "Target.detachedFromTarget" && childId) {
      session.childSessions.delete(childId);
    }
    const message = {
      sessionId: source.sessionId ?? session.sessionId,
      method,
      params,
    };
    if (replayed) this.sendToClient(message, true);
    else this.sendToClient(message);
  }

  private async attachTab(tabId: number): Promise<TabSession> {
    const existing = this.tabSessions.get(tabId);
    if (existing) {
      return existing;
    }
    const attaching = this.attachingTabs.get(tabId);
    if (attaching) {
      return await attaching;
    }
    const promise: Promise<TabSession> = this.attachTabOnce(
      tabId, () => this.attachingTabs.get(tabId) === promise,
    ).finally(() => {
      if (this.attachingTabs.get(tabId) === promise) this.attachingTabs.delete(tabId);
    });
    this.attachingTabs.set(tabId, promise);
    return await promise;
  }

  private async attachKnownTab(tabId: number): Promise<TabSession | undefined> {
    const tab = this.knownTabs.get(tabId);
    try {
      return await this.attachTab(tabId);
    } catch (error) {
      if (this.knownTabs.get(tabId) === tab) this.knownTabs.delete(tabId);
      this.reportError(error);
      return undefined;
    }
  }

  private async refreshBrowserVersion(): Promise<void> {
    if (this.browserVersion || this.tabSessions.size === 0) {
      return;
    }
    if (this.browserVersionPromise) {
      await this.browserVersionPromise;
      return;
    }
    const refresh = this.refreshBrowserVersionOnce().finally(() => {
      this.browserVersionPromise = undefined;
    });
    this.browserVersionPromise = refresh;
    await refresh;
  }

  private async refreshBrowserVersionOnce(): Promise<void> {
    try {
      const result = BrowserVersionSchema.parse(
        await this.sendBrowserCommand("Browser.getVersion", {}),
      );
      this.storeBrowserVersion({ ...result, protocolVersion: "1.3" });
    } catch (error) {
      this.reportError(error);
      await this.refreshBrowserVersionFromUserAgent();
    }
  }

  private async refreshBrowserVersionFromUserAgent(): Promise<void> {
    try {
      const result = UserAgentResultSchema.parse(
        await this.sendBrowserCommand("Runtime.evaluate", {
          expression: "navigator.userAgent",
          returnByValue: true,
        }),
      );
      this.storeBrowserVersion({
        protocolVersion: "1.3",
        product: productFromUserAgent(result.result.value),
        userAgent: result.result.value,
      });
    } catch (error) {
      this.reportError(error);
    }
  }

  private storeBrowserVersion(version: Record<string, unknown>): void {
    this.browserVersion = version;
    this.cacheBrowserVersion(version);
  }

  private async attachTabOnce(
    tabId: number,
    isCurrent: () => boolean,
  ): Promise<TabSession> {
    await this.sendToExtension("chrome.debugger.attach", {
      target: { tabId },
    });
    this.assertCurrentTab(tabId, isCurrent);
    const result = TargetInfoResultSchema.parse(
      await this.sendToExtension("chrome.debugger.sendCommand", {
        target: { tabId },
        method: "Target.getTargetInfo",
        params: {},
      }),
    );
    this.assertCurrentTab(tabId, isCurrent);
    const session: TabSession = {
      tabId,
      sessionId: `mie-tab-${this.nextSessionId++}`,
      targetInfo: result.targetInfo,
      childSessions: new Set(),
    };
    this.tabSessions.set(tabId, session);
    this.sendToClient({
      method: "Target.attachedToTarget",
      params: {
        sessionId: session.sessionId,
        targetInfo: { ...session.targetInfo, attached: true },
        waitingForDebugger: false,
      },
    });
    await this.refreshBrowserVersion();
    return session;
  }

  private assertCurrentTab(tabId: number, isCurrent: () => boolean): void {
    if (!this.knownTabs.has(tabId) || !isCurrent()) {
      throw new Error("Managed tab left during attachment.");
    }
  }

  private detachTab(tabId: number): void {
    const session = this.tabSessions.get(tabId);
    if (!session) {
      return;
    }
    this.tabSessions.delete(tabId);
    this.sendToClient({
      method: "Target.detachedFromTarget",
      params: {
        sessionId: session.sessionId,
        targetId: session.targetInfo.targetId,
      },
    });
  }

  private findSession(
    predicate: (session: TabSession) => boolean,
  ): TabSession | undefined {
    return [...this.tabSessions.values()].find(predicate);
  }
}

function placeholderVersion(): Record<string, unknown> {
  return {
    protocolVersion: "1.3",
    product: "Chrome/mie-relay",
    revision: "mie-relay",
    userAgent: "Chrome/mie-relay",
    jsVersion: "0",
  };
}

function productFromUserAgent(userAgent: string): string {
  const match = userAgent.match(/(?:HeadlessChrome|Chrome)\/([^ ]+)/);
  return match?.[1] ? `Chrome/${match[1]}` : "Chrome/mie-relay";
}
