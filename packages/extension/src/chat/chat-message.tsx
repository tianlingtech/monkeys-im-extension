import type { ChatMessage } from "./protocol.js";

export function ChatMessageView({
  message,
  pending,
  userLabel = "You",
}: {
  message: ChatMessage;
  pending: boolean;
  userLabel?: string;
}) {
  if (message.role === "assistant" && !message.text && !pending) return null;
  const sections = message.text.split(/```[^\n]*\n([\s\S]*?)(?:```|$)/);
  return (
    <article
      className={`message ${message.role}`}
      aria-label={message.role === "user" ? userLabel : "Monkeys"}
    >
      {message.files.length > 0 && (
        <div className="message-files">
          {message.files.map((file, index) => (
            <span className="message-file" key={index}>
              📎 {file}
            </span>
          ))}
        </div>
      )}
      {!message.text && message.role === "assistant" ? (
        <span className="thinking">•••</span>
      ) : (
        sections.map((section, index) =>
          index % 2 ? (
            <pre key={index}>
              <code>{section}</code>
            </pre>
          ) : (
            <span className="message-text" key={index}>
              {section}
            </span>
          ),
        )
      )}
    </article>
  );
}
