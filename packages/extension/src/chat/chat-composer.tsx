import { PlusIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { ModelEffortPicker } from "./monkeys/components/model-picker/model-effort-picker.js";
import { PriceBreakdownPopover } from "./monkeys/components/composer/price-breakdown.js";
import { UploadButton } from "./monkeys/components/composer/upload-button.js";
import { SendButton } from "./monkeys/components/composer/send-button.js";
import { useComposerHeight } from "./monkeys/hooks/use-composer-height.js";
import { resolveComposerPriceBreakdown } from "./monkeys/lib/billing/price-breakdown.js";
import { gateByMembershipTier } from "./monkeys/lib/membership/model-gating.js";
import { resolveEffortFallback } from "./monkeys/lib/chat/effort-fallback.js";
import { CHAT_INPUT_COUNTER_THRESHOLD } from "./monkeys/lib/chat/input-limits.js";
import { MAX_ATTACHMENTS, MAX_FILE_BYTES, type ChatState } from "./protocol.js";
import type { PanelTransport } from "./panel-transport.js";

interface Props {
  state: ChatState;
  transport: PanelTransport;
  accepted: number;
  onNotice: (text: string) => void;
}

export function ChatComposer({ state, transport, accepted, onNotice }: Props) {
  const t = useTranslations("composer");
  const ui = useTranslations("mie");
  const [text, setText] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [effort, setEffort] = useState<string | undefined>();
  const [preparing, setPreparing] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const busy = state.phase === "running" || state.phase === "stopping";
  const modelId = selectedId || state.defaultModelId || "";
  const model = state.models.find((item) => item.id === modelId);
  const descriptor = model?.reasoningEffort;
  const level = effort ?? descriptor?.default;
  const row = {
    minMembershipTier: model?.requiredMembershipTier,
    effortMembershipTiers: model?.effortMembershipTiers,
  };
  const gate = gateByMembershipTier({
    viewerTier: state.viewerMembershipTier,
    row,
    effort: level,
  });
  const price = resolveComposerPriceBreakdown({
    model,
    priceFactor: state.priceFactor,
    sandboxCharged: false,
  });
  const enabled = state.phase === "ready" && !!model;
  const uploading =
    preparing > 0 || state.attachments.some((item) => item.status !== "ready");
  const canSend =
    enabled &&
    gate.ok &&
    !uploading &&
    (text.trim().length > 0 || state.attachments.length > 0);
  useComposerHeight(textarea, text);
  useEffect(() => {
    setText("");
  }, [accepted]);
  useEffect(() => {
    const fallback = resolveEffortFallback({
      row,
      viewerTier: state.viewerMembershipTier,
      levels: descriptor?.levels ?? [],
      effort: level ?? null,
    });
    if (fallback) setEffort(fallback);
  }, [modelId, state.viewerMembershipTier]);

  function submit() {
    if (!canSend || !model) return;
    onNotice("");
    transport.send({
      type: "send",
      text,
      modelId: model.id,
      effort: level,
      shareTab: true,
    });
  }

  async function addFiles(picked: File[]) {
    if (!enabled || picked.length === 0) return;
    if (picked.length + state.attachments.length + preparing > MAX_ATTACHMENTS) {
      onNotice(ui("fileLimit", { max: MAX_ATTACHMENTS }));
      return;
    }
    setPreparing((count) => count + picked.length);
    for (const file of picked) {
      try {
        if (!file.size || file.size > MAX_FILE_BYTES) {
          throw new Error(ui("fileSize"));
        }
        const base64 = await fileBase64(file);
        transport.send({
          type: "upload",
          id: crypto.randomUUID(),
          name: file.name,
          mediaType: file.type,
          base64,
        });
      } catch (error) {
        onNotice(error instanceof Error ? error.message : ui("readFileFailed"));
      } finally {
        setPreparing((count) => count - 1);
      }
    }
  }

  return (
    <div className="composer-wrap">
      <div
        className="mie-composer rounded-3xl border border-border bg-card p-3"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void addFiles(Array.from(event.dataTransfer.files));
        }}
      >
        <div className="attachment-strip">
          {state.attachments.map((file) => (
            <div className="attachment" key={file.id}>
              <span className="attachment-name">
                {file.name}
                {file.status === "uploading"
                  ? ` · ${ui("preparing")}`
                  : file.status === "error"
                    ? ` · ${ui("failed")}`
                    : ""}
              </span>
              <button
                className="icon-button"
                type="button"
                disabled={busy}
                aria-label={ui("removeFile", { name: file.name })}
                onClick={() =>
                  transport.send({
                    type: "remove_attachment",
                    id: file.id,
                  })
                }
              >
                <XIcon size={13} />
              </button>
            </div>
          ))}
          {preparing > 0 && <span className="muted text-xs">{ui("preparing")}</span>}
        </div>
        <textarea
          ref={textarea}
          className="mie-prompt"
          value={text}
          maxLength={32000}
          rows={1}
          disabled={!enabled}
          placeholder={ui("ask")}
          aria-label={ui("ask")}
          data-testid="chat-input"
          onChange={(event) => setText(event.target.value)}
          onPaste={(event) => {
            const picked = Array.from(event.clipboardData.files);
            if (picked.length) {
              event.preventDefault();
              void addFiles(picked);
            }
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229
            ) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="composer-toolbar">
          <UploadButton
            label={t("uploadFiles")}
            disabled={!enabled}
            icon={<PlusIcon className="size-4" />}
            onClick={() => files.current?.click()}
          />
          <div className="composer-toolbar-right">
            {text.length > CHAT_INPUT_COUNTER_THRESHOLD && (
              <span className="muted text-[10px]">{text.length}/32000</span>
            )}
            {price && (
              <PriceBreakdownPopover breakdown={price} modelName={model?.name ?? ""} />
            )}
            <fieldset
              className="model-controls"
              disabled={busy || state.models.length === 0}
            >
              <ModelEffortPicker
                options={state.models}
                value={modelId}
                defaultModelId={state.defaultModelId}
                pickerTiering={state.pickerTiering}
                effortLevels={descriptor?.levels}
                effortValue={level}
                defaultEffort={descriptor?.default}
                effortMembershipTiers={model?.effortMembershipTiers}
                viewerMembershipTier={state.viewerMembershipTier}
                onModelChange={(id) => {
                  setSelectedId(id);
                  setEffort(undefined);
                }}
                onEffortChange={setEffort}
                surface="chip"
                closeSignal={busy ? 1 : 0}
              />
            </fieldset>
            {busy ? (
              <button
                type="button"
                className="composer-stop"
                aria-label={ui("stop")}
                data-testid="stop-button"
                onClick={() => transport.send({ type: "stop" })}
              >
                <SquareIcon size={14} />
              </button>
            ) : (
              <SendButton
                canSend={canSend}
                label={t("send")}
                onClick={submit}
                testId="send-button"
              />
            )}
          </div>
        </div>
        <input
          ref={files}
          type="file"
          multiple
          hidden
          aria-label={t("uploadFiles")}
          onChange={(event) => {
            void addFiles(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("无法读取附件."));
        return;
      }
      resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("无法读取附件."));
    reader.onabort = () => reject(new Error("附件读取已取消."));
    reader.readAsDataURL(file);
  });
}
