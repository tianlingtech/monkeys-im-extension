import { touchRelayActivity } from "./tools/tab-activity.js";
import { isManagedTab } from "./tools/tabs.js";
import { withFeedbackHidden } from "./tools/visual-feedback.js";

// Session setup that playwright sends to every page on connect; it does not
// operate the page, so it must not light the indicator on untouched tabs.
const PASSIVE_METHODS = [
  /\.(enable|disable)$/,
  /^Target\./,
  /^Browser\./,
  /^Emulation\./,
  /^Runtime\.(runIfWaitingForDebugger|addBinding|releaseObject|releaseObjectGroup)$/,
  /^Page\.(getFrameTree|setLifecycleEventsEnabled|createIsolatedWorld)$/,
  /^Page\.(add|remove)ScriptToEvaluateOnNewDocument$/,
  /^Page\.(setInterceptFileChooserDialog|setBypassCSP)$/,
  /^Network\.(setCacheDisabled|setExtraHTTPHeaders|setUserAgentOverride)$/,
];

interface RelayTarget { tabId: number; sessionId?: string | undefined }

export async function withRelayActivity<T>(
  target: RelayTarget, method: string, action: () => Promise<T>,
): Promise<T> {
  if (PASSIVE_METHODS.some((pattern) => pattern.test(method))) {
    return await action();
  }
  touchRelayActivity(target.tabId, isManagedTab);
  try {
    if (method !== "Page.captureScreenshot" || target.sessionId) {
      return await action();
    }
    return await withFeedbackHidden(target.tabId, action);
  } finally {
    touchRelayActivity(target.tabId, isManagedTab);
  }
}
