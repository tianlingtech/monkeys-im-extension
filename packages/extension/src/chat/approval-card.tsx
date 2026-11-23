import { useState } from "react";
import { actionPreview } from "./action-preview.js";
import type { ChatEvent } from "./protocol.js";
import type { PanelTransport } from "./panel-transport.js";
import type { UiLocale } from "./locales.js";
import { uiText } from "./ui-messages.js";

export function ApprovalCard({ request, transport, locale }: {
  request: Extract<ChatEvent, { type: "approval" }>;
  transport: PanelTransport;
  locale: UiLocale;
}) {
  const [sent, setSent] = useState(false);
  const preview = actionPreview(request.name, request.details, locale);
  const decide = (allowed: boolean) => {
    setSent(true);
    transport.send({ type: "approve_action", id: request.id, allowed });
  };
  const t = (key: string) => uiText(locale, key);
  return (
    <section className="action-approval" aria-label={t("approvalTitle")}>
      <strong role="status">{t("approvalTitle")}</strong>
      <div className="approval-content">
        {request.description && <p className="approval-description">{request.description}</p>}
        <p className={request.description ? "approval-facts" : "approval-description"}>
          {preview?.summary ?? t("actionUnavailable")}
        </p>
        {preview?.position && <p className="approval-facts">{preview.position}</p>}
        {preview?.targets.map((target, index) =>
          <p className="approval-target" key={index}>{target}</p>)}
        <details className="action-details">
          <summary>{t("actionDetails")}</summary>
          <pre>{request.details}</pre>
        </details>
      </div>
      <div className="approval-actions">
        <button disabled={sent} onClick={() => decide(false)}>{t("denyAction")}</button>
        <button disabled={sent || !preview} onClick={() => decide(true)}>{t("allowAction")}</button>
      </div>
    </section>
  );
}
