import {
  LoaderCircleIcon,
  SparklesIcon,
  SquarePenIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApprovalCard } from "./approval-card.js";
import { ChatComposer } from "./chat-composer.js";
import { ChatMessageView } from "./chat-message.js";
import { ServerOriginContext } from "./server-context.js";
import { ChatStateSchema, type ChatEvent, type ChatMessage } from "./protocol.js";
import type { PanelTransport } from "./panel-transport.js";
import { ResourceContext, useResource } from "./monkeys/adapters/resources.js";
import { CreditsPopover } from "./monkeys/components/nav/credits-popover.js";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "./monkeys/components/ui/popover.js";
import { TooltipProvider } from "./monkeys/components/ui/tooltip.js";
import { DAILY_REFRESH_RESET_TIME } from "./monkeys/lib/billing/constants.js";
import { IntlProvider, useLocale } from "use-intl";
import { uiMessages, uiText, safeLocale } from "./ui-messages.js";
import { noticeText } from "./notice-language.js";

type Item =
  | { kind: "message"; id: string; message: ChatMessage }
  | { kind: "tool"; id: string; name: string; status: string };
const TOOL_LABELS: Record<string, string> = {
  mie_tabs_context: "toolContext",
  mie_tabs_create: "toolCreate",
  mie_tabs_close: "toolClose",
  mie_navigate: "toolNavigate",
  mie_read_page: "toolRead",
  mie_get_page_text: "toolText",
  mie_find: "toolFind",
  mie_computer: "toolComputer",
  mie_form_input: "toolForm",
};

export function PanelApp({ transport }: { transport: PanelTransport }) {
  const [state, setState] = useState(() =>
    ChatStateSchema.parse({
      phase: "signed_out",
      models: [],
      attachments: [],
    }),
  );
  const [items, setItems] = useState<Item[]>([]);
  const [initializing, setInitializing] = useState(true);
  const [notice, setNotice] = useState("");
  const [approval, setApproval] = useState<
    Extract<ChatEvent, { type: "approval" }> | null
  >(null);
  const [accepted, setAccepted] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const unsubscribe = transport.subscribe((event: ChatEvent) => {
      if (event.type === "connection_closed") setApproval(null);
      else if (event.type === "approval") setApproval(event);
      else if (event.type === "approval_closed") {
        setApproval((current) => current?.id === event.id ? null : current);
      } else if (event.type === "state") {
        if (event.state.phase !== "running") setApproval(null);
        setState(event.state);
        setInitializing(false);
      } else if (event.type === "notice") {
        setNotice(event.text);
        setInitializing(false);
      } else if (event.type === "reset") {
        setItems([]);
        setApproval(null);
        setNotice("");
        setAccepted((value) => value + 1);
      } else if (event.type === "accepted") setAccepted((value) => value + 1);
      else if (event.type === "message" || event.type === "tool") {
        const item: Item =
          event.type === "message"
            ? { kind: "message", id: event.message.id, message: event.message }
            : { kind: "tool", id: event.id, name: event.name, status: event.status };
        setItems((current) => {
          const replacesId = event.type === "message" ? event.replacesId : undefined;
          const hasCurrent = current.some((old) => old.id === item.id);
          const rows = hasCurrent
            ? current.filter((old) => old.id !== replacesId)
            : current;
          return rows.some((old) => old.id === item.id || old.id === replacesId)
            ? rows.map((old) =>
                old.id === item.id || old.id === replacesId ? item : old,
              )
            : [...rows, item];
        });
      }
    });
    void transport.initialize().catch((error: unknown) => {
      setInitializing(false);
      setNotice(error instanceof Error ? error.message : "无法打开聊天连接.");
    });
    return unsubscribe;
  }, [transport]);
  useEffect(() => {
    if (follow.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [items]);

  const busy =
    state.phase === "running" ||
    state.phase === "stopping" ||
    state.phase === "signing_out";
  const lastMessageId = items.findLast((item) => item.kind === "message")?.id;
  const locale = state.user?.locale ?? "en";
  const t = (key: string) => uiText(locale, key);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <IntlProvider locale={locale} messages={uiMessages(locale)}>
      <ServerOriginContext.Provider value={state.serverOrigin}>
        <ResourceContext.Provider value={transport.request}>
          <TooltipProvider>
            <header className="topbar">
              <div className="brand">
                <img src="sheep.svg" alt="" width={18} height={18} />
                <span>MIE By Monkeys.im</span>
              </div>
              <div className="header-actions">
                {!state.user && items.length > 0 && state.phase === "signed_out" && (
                  <button
                    className="text-xs"
                    onClick={() => transport.send({ type: "login" })}
                  >
                    {t("signIn")}
                  </button>
                )}
                {!state.user && items.length > 0 && state.phase === "signing_in" && (
                  <button
                    className="text-xs"
                    onClick={() => transport.send({ type: "cancel_login" })}
                  >
                    {t("cancel")}
                  </button>
                )}
                {state.user && <CreditDisplay updatedBalance={state.balance} />}
                <button
                  className="icon-button"
                  aria-label={t("newChat")}
                  title={t("newChat")}
                  disabled={busy}
                  onClick={() => transport.send({ type: "new_chat" })}
                >
                  <SquarePenIcon />
                </button>
                {state.user && (
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        className="icon-button"
                        aria-label={t("account")}
                        title={state.user.name}
                      >
                        <UserRoundIcon />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-56">
                      <p className="truncate text-sm">{state.user.name}</p>
                      <button
                        className="text-button"
                        disabled={state.phase === "signing_out"}
                        onClick={() => transport.send({ type: "logout" })}
                      >
                        {t("signOut")}
                      </button>
                    </PopoverContent>
                  </Popover>
                )}
                <button
                  className="icon-button"
                  aria-label={t("close")}
                  title={t("close")}
                  onClick={() => {
                    transport.send({ type: "stop" });
                    void closePanel().catch((error: unknown) =>
                      setNotice(
                        error instanceof Error ? error.message : "无法关闭侧栏.",
                      ),
                    );
                  }}
                >
                  <XIcon />
                </button>
              </div>
            </header>
            <main
              id="conversation"
              ref={scroll}
              tabIndex={0}
              aria-label={t("conversation")}
              onScroll={() => {
                const node = scroll.current;
                follow.current =
                  !node || node.scrollHeight - node.scrollTop - node.clientHeight < 100;
              }}
            >
              {items.length === 0 && (
                <div className="welcome">
                  <img
                    className="welcome-logo"
                    src="sheep.svg"
                    width={60}
                    height={60}
                    alt="MIE"
                  />
                  {initializing ? (
                    <LoaderCircleIcon
                      className="size-5 animate-spin text-muted-foreground"
                      role="status"
                      aria-label={t("connecting")}
                      data-testid="chat-restoring"
                    />
                  ) : !state.user && (
                    <div className="login-view">
                      {state.phase === "signing_in" ? (
                        <>
                          <p className="muted">{t("confirmLogin")}</p>
                          <code id="login-code">{state.loginCode}</code>
                          <button
                            className="text-button"
                            onClick={() => transport.send({ type: "cancel_login" })}
                          >
                            {t("cancel")}
                          </button>
                        </>
                      ) : (
                        <button
                          className="login-button"
                          onClick={() => transport.send({ type: "login" })}
                        >
                          {t("signIn")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div
                id="messages"
                role="log"
                aria-live="polite"
                aria-relevant="additions text"
              >
                {items.map((item) =>
                  item.kind === "message" ? (
                    <ChatMessageView
                      key={item.id}
                      message={item.message}
                      userLabel={t("you")}
                      pending={state.phase === "running" && item.id === lastMessageId}
                    />
                  ) : (
                    <div
                      key={item.id}
                      className="tool-status"
                      data-status={item.status}
                    >
                      {t(TOOL_LABELS[item.name] ?? "toolComputer")}
                      {item.status === "done"
                        ? ` · ${t("done")}`
                        : item.status === "error"
                          ? ` · ${t("failed")}`
                          : "…"}
                    </div>
                  ),
                )}
              </div>
            </main>
            <footer>
              {approval && (
                <ApprovalCard key={approval.id} request={approval}
                  transport={transport} locale={locale} />
              )}
              {notice && (
                <div id="notice" role="status">
                  {noticeText(notice, locale)}
                </div>
              )}
              {state.user ? (
                <ChatComposer
                  state={state}
                  transport={transport}
                  accepted={accepted}
                  onNotice={setNotice}
                />
              ) : (
                <div className="mie-composer rounded-3xl border border-border bg-card p-3">
                  <textarea
                    className="mie-prompt"
                    aria-label={t("ask")}
                    disabled
                    placeholder={t("ask")}
                  />
                </div>
              )}
              <details className="chat-disclaimer">
                <summary>{t("disclaimerShort")}</summary>
                <p>{uiMessages(locale).composer.disclaimer}</p>
              </details>
            </footer>
          </TooltipProvider>
        </ResourceContext.Provider>
      </ServerOriginContext.Provider>
    </IntlProvider>
  );
}

function CreditDisplay({ updatedBalance }: { updatedBalance?: string }) {
  const locale = useLocale();
  const { data, error, execute } = useResource("balance");
  useEffect(() => {
    if (updatedBalance) void execute();
  }, [updatedBalance]);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          className="credits-pill"
          aria-label={uiText(safeLocale(locale), "credits")}
          data-testid="credits-balance"
        >
          <SparklesIcon size={14} />
          <span>
            {data ? (data.available ?? data.totalBalance).toLocaleString(locale) : "—"}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 max-w-[calc(100vw-24px)]">
        {error ? (
          <p className="text-xs text-destructive" role="alert">
            {noticeText(error, safeLocale(locale))}
          </p>
        ) : (
          <CreditsPopover balance={data} resetTime={DAILY_REFRESH_RESET_TIME} />
        )}
      </PopoverContent>
    </Popover>
  );
}

async function closePanel(): Promise<void> {
  if (typeof chrome.sidePanel.close !== "function") {
    window.close();
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) throw new Error("无法确定当前标签页.");
  await chrome.sidePanel.close({ tabId: tab.id });
}
