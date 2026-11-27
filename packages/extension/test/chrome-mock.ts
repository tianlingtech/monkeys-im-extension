import { vi } from "vitest";

export class MockChromeEvent<Args extends unknown[]> {
  private readonly listeners = new Set<(...args: Args) => void>();

  public get listenerCount(): number {
    return this.listeners.size;
  }

  public addListener = (listener: (...args: Args) => void): void => {
    this.listeners.add(listener);
  };

  public removeListener = (listener: (...args: Args) => void): void => {
    this.listeners.delete(listener);
  };

  public emit(...args: Args): void {
    for (const listener of this.listeners) {
      listener(...args);
    }
  }
}

export function createChromeMock() {
  const sessionValues: Record<string, unknown> = {};
  const storageValues: Record<string, unknown> = {};
  const attachedTabs = new Set<number>();
  const debuggerOnDetach = new MockChromeEvent<[chrome.debugger.Debuggee, string]>();
  const debuggerOnEvent = new MockChromeEvent<[
    chrome.debugger.Debuggee,
    string,
    object | undefined,
  ]>();
  const tabsOnCreated = new MockChromeEvent<[chrome.tabs.Tab]>();
  const tabsOnRemoved = new MockChromeEvent<[number, chrome.tabs.TabRemoveInfo]>();
  const tabsOnUpdated = new MockChromeEvent<[
    number,
    chrome.tabs.TabChangeInfo,
    chrome.tabs.Tab,
  ]>();
  const alarmsOnAlarm = new MockChromeEvent<[chrome.alarms.Alarm]>();
  const navigationOnCreated = new MockChromeEvent<[
    chrome.webNavigation.WebNavigationSourceCallbackDetails,
  ]>();
  return {
    storage: { session: {
      get: vi.fn(async (key: string) => key in sessionValues
        ? { [key]: structuredClone(sessionValues[key]) } : {}),
      set: vi.fn(async (values: Record<string, unknown>) => {
        Object.assign(sessionValues, structuredClone(values));
      }),
      remove: vi.fn(async (key: string) => { delete sessionValues[key]; }),
    }, local: {
      get: vi.fn(async (keys: string | string[]) => Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys]).filter(key => key in storageValues)
          .map(key => [key, structuredClone(storageValues[key])]),
      )),
      set: vi.fn(async (values: Record<string, unknown>) => {
        Object.assign(storageValues, structuredClone(values));
      }),
    } },
    webNavigation: {
      onCommitted: new MockChromeEvent<[chrome.webNavigation.WebNavigationFramedCallbackDetails]>(),
      onDOMContentLoaded: new MockChromeEvent<[chrome.webNavigation.WebNavigationFramedCallbackDetails]>(),
      onCreatedNavigationTarget: navigationOnCreated,
    },
    alarms: {
      create: vi.fn(async () => undefined),
      onAlarm: alarmsOnAlarm,
    },
    debugger: {
      attach: vi.fn(async (target: chrome.debugger.Debuggee) => {
        if (target.tabId !== undefined) attachedTabs.add(target.tabId);
      }),
      detach: vi.fn(async (target: chrome.debugger.Debuggee) => {
        if (target.tabId !== undefined) attachedTabs.delete(target.tabId);
      }),
      getTargets: vi.fn(async () => [...attachedTabs].map((tabId) => ({
        id: String(tabId), tabId, attached: true,
        type: "page", title: "", url: "",
      }))),
      onDetach: debuggerOnDetach,
      onEvent: debuggerOnEvent,
      sendCommand: vi.fn(async () => ({})),
    },
    runtime: {
      id: "mie-test",
      getManifest: vi.fn(() => ({ version: "0.9.0" })),
      getURL: (file: string) => `chrome-extension://mie-test/${file}`,
      onMessage: new MockChromeEvent<[
        unknown, chrome.runtime.MessageSender, (response: unknown) => void,
      ]>(),
      connectNative: vi.fn(),
      lastError: undefined,
    },
    windows: {
      get: vi.fn(async (id: number) => ({ id, focused: false, state: "normal",
        width: 1280, height: 800 })),
      getAll: vi.fn(async () => [{ id: 1 }]),
      onCreated: new MockChromeEvent<[chrome.windows.Window]>(),
      onRemoved: new MockChromeEvent<[number]>(),
    },
    tabGroups: {
      onCreated: new MockChromeEvent<[chrome.tabGroups.TabGroup]>(),
      onUpdated: new MockChromeEvent<[chrome.tabGroups.TabGroup]>(),
      onRemoved: new MockChromeEvent<[chrome.tabGroups.TabGroup]>(),
      query: vi.fn(async () => []),
      update: vi.fn(async () => undefined),
    },
    tabs: {
      create: vi.fn(),
      get: vi.fn(async (tabId: number) => ({ id: tabId })),
      group: vi.fn(async () => 1),
      onCreated: tabsOnCreated,
      onRemoved: tabsOnRemoved,
      onUpdated: tabsOnUpdated,
      query: vi.fn(async () => []),
      remove: vi.fn(async () => undefined),
      update: vi.fn(),
    },
  };
}
