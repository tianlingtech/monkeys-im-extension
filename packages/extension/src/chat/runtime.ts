import { CHAT_PORT, ChatCommandSchema, type ChatEvent } from "./protocol.js";
import { ChatSession } from "./session.js";
import { chatError } from "./privacy.js";
import {
  SERVER_SETTINGS_PORT,
  SERVER_STORAGE_KEY,
  readServerOrigin,
} from "./server-origin.js";
import { serveServerSettings } from "./server-settings.js";

export function trustedPanelSender(sender: chrome.runtime.MessageSender | undefined) {
  return (
    sender?.id === chrome.runtime.id &&
    sender.url === chrome.runtime.getURL("sidepanel.html")
  );
}

function connectPanel(port: chrome.runtime.Port): void {
  let connected = true;
  let session: ChatSession | undefined;
  const emit = (event: ChatEvent) => {
    if (connected) port.postMessage(event);
  };
  const close = () => {
    if (!connected) return;
    connected = false;
    chrome.storage.onChanged.removeListener(onSettingsChanged);
    void session?.dispose().catch((error: unknown) => {
      console.error("Chat session cleanup failed.", { reason: chatError(error) });
    });
    port.disconnect();
  };
  const onSettingsChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (area === "local" && SERVER_STORAGE_KEY in changes) close();
  };
  chrome.storage.onChanged.addListener(onSettingsChanged);
  const ready = readServerOrigin()
    .then((origin) => {
      if (connected) session = new ChatSession(emit, origin);
      return session;
    })
    .catch((error: unknown) => {
      console.error("Chat server configuration failed.", {
        reason: error instanceof Error ? error.name : "Unknown settings error.",
      });
      emit({ type: "notice", text: "无法读取服务地址, 请在选项中重新保存." });
      close();
      return undefined;
    });
  port.onMessage.addListener((raw: unknown) => {
    const parsed = ChatCommandSchema.safeParse(raw);
    if (!parsed.success) {
      emit({ type: "notice", text: "无效的聊天请求." });
      return;
    }
    void ready
      .then((active) => {
        if (connected) return active?.command(parsed.data);
      })
      .catch((error: unknown) => {
        const reason = chatError(error);
        console.error("Chat command failed.", { reason });
        emit({ type: "notice", text: reason });
      });
  });
  port.onDisconnect.addListener(close);
}

export function startChatRuntime(): void {
  chrome.action.onClicked.addListener(({ id: tabId }) => {
    if (tabId === undefined) return;
    // After the first click, Chrome toggles this tab's registered panel itself.
    const options = { tabId, path: "sidepanel.html", enabled: true };
    chrome.sidePanel.setOptions(options, () => {
      if (chrome.runtime.lastError) {
        console.error("Chat side panel setup failed.", {
          reason: chatError(new Error(chrome.runtime.lastError.message)),
        });
        return;
      }
      void chrome.sidePanel.open({ tabId }).catch((error: unknown) => {
        console.error("Chat side panel open failed.", { reason: chatError(error) });
      });
    });
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === SERVER_SETTINGS_PORT) {
      serveServerSettings(port);
      return;
    }
    if (port.name !== CHAT_PORT) return;
    if (!trustedPanelSender(port.sender)) {
      port.disconnect();
      return;
    }
    connectPanel(port);
  });
  void chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error: unknown) => {
      console.error("Chat side panel setup failed.", { reason: chatError(error) });
    });
}
