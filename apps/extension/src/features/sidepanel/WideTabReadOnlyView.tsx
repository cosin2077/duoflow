import { PRODUCT_NAME } from "@web-assist/brand";
import type { AgentRun, AgentSessionSnapshot } from "@web-assist/contracts";
import { ChevronDown, Download, FileJson, Route } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { type AgentSource, createChromeAgentSource } from "../agent/source";
import { conversationMarkdown, downloadText, exportFileBase } from "../chat/conversation-download";
import { displayConversationTitle } from "../chat/display-title";
import { projectHistoryForDisplay } from "../chat/history-display";
import { MessageList } from "../chat/MessageList";
import { chromeTrajectorySource } from "../trajectory/source";

export interface WideTabReadOnlyViewProps {
  initialRunId?: AgentRun["id"] | undefined;
  agentSource?: AgentSource | undefined;
}

/**
 * Wide-screen read-only conversation viewer opened via `sidepanel.html?mode=tab&runId=...`.
 * Avoids concurrent write/draft lock contention with the native Side Panel while providing full
 * wide-viewport reading, copying, and Markdown/JSON/Trajectory exports.
 */
export function WideTabReadOnlyView({ initialRunId, agentSource }: WideTabReadOnlyViewProps) {
  const { t } = useI18n();
  const source = useMemo(
    () =>
      agentSource ?? (typeof chrome !== "undefined" ? createChromeAgentSource(null) : undefined),
    [agentSource],
  );
  const [history, setHistory] = useState<AgentSessionSnapshot[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<AgentRun["id"] | undefined>(initialRunId);
  const [snapshot, setSnapshot] = useState<AgentSessionSnapshot>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!source) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError(undefined);
    void (async () => {
      const listed = await (source.listHistory?.() ?? source.list()).catch(() => []);
      if (!active) return;
      setHistory(listed);
      const targetId = selectedRunId ?? listed[0]?.run.id;
      if (!targetId) {
        setSnapshot(undefined);
        return;
      }
      const loaded = await (source.getHistory?.(targetId) ?? source.get(targetId));
      if (!active) return;
      setSnapshot(loaded ?? listed.find((item) => item.run.id === targetId));
    })()
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : t("wideView.loadError"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedRunId, source, t]);

  const messages = useMemo(
    () => projectHistoryForDisplay(snapshot?.messages ?? [], "context"),
    [snapshot?.messages],
  );
  const title = displayConversationTitle(snapshot?.conversation.title ?? PRODUCT_NAME, t);

  return (
    <main
      className="wa-root wa-chat-shell is-sidepanel wa-wide-readonly-root"
      aria-label={t("wideView.aria", { product: PRODUCT_NAME })}
    >
      <div className="wa-wide-readonly-topbar">
        <header className="wa-chat-header wa-wide-readonly-header">
          <div className="wa-chat-identity wa-wide-readonly-identity">
            <h1 title={title}>{title}</h1>
            <span className="wa-wide-readonly-badge" role="status">
              {t("wideView.badge")}
            </span>
          </div>
          <div className="wa-wide-readonly-actions">
            {history.length > 1 ? (
              <div className="wa-wide-readonly-select-wrap">
                <select
                  className="wa-wide-readonly-select"
                  aria-label={t("wideView.switchChatAria")}
                  value={snapshot?.run.id ?? ""}
                  onChange={(event) => {
                    const next = event.target.value as AgentRun["id"];
                    if (next) setSelectedRunId(next);
                  }}
                >
                  {history.map((item) => (
                    <option key={item.run.id} value={item.run.id}>
                      {displayConversationTitle(item.conversation.title, t)}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  aria-hidden="true"
                  size={14}
                  className="wa-wide-readonly-select-chevron"
                />
              </div>
            ) : null}
            <button
              type="button"
              className="wa-wide-readonly-btn"
              aria-label={t("wideView.exportMdAria")}
              title={t("wideView.exportMdTitle")}
              disabled={messages.length === 0}
              onClick={() =>
                downloadText(
                  `${exportFileBase(title)}.md`,
                  conversationMarkdown(title, messages),
                  "text/markdown",
                )
              }
            >
              <Download aria-hidden="true" size={15} />
              <span>Markdown</span>
            </button>
            <button
              type="button"
              className="wa-wide-readonly-btn"
              aria-label={t("wideView.exportJsonAria")}
              title={t("wideView.exportJsonTitle")}
              disabled={!snapshot || messages.length === 0}
              onClick={() => {
                if (!snapshot) return;
                downloadText(
                  `${exportFileBase(title)}.json`,
                  JSON.stringify(snapshot, null, 2),
                  "application/json",
                );
              }}
            >
              <FileJson aria-hidden="true" size={15} />
              <span>JSON</span>
            </button>
            {snapshot ? (
              <button
                type="button"
                className="wa-wide-readonly-btn"
                aria-label={t("wideView.exportTrajectoryAria")}
                title={t("wideView.exportTrajectoryAria")}
                onClick={() => void chromeTrajectorySource.exportConversation(snapshot.run.id)}
              >
                <Route aria-hidden="true" size={15} />
                <span>{t("wideView.trajectory")}</span>
              </button>
            ) : null}
          </div>
        </header>
        <div className="wa-wide-readonly-notice" role="note">
          {t("wideView.notice")}
        </div>
      </div>
      <div className="wa-message-scroll wa-wide-readonly-scroll">
        <div className="wa-wide-readonly-body">
          {error ? (
            <div className="wa-sidepanel-load-error" role="alert">
              <span>{error}</span>
            </div>
          ) : loading ? (
            <div className="wa-clip-empty">{t("wideView.loading")}</div>
          ) : messages.length === 0 ? (
            <div className="wa-clip-empty">{t("wideView.empty")}</div>
          ) : (
            <MessageList compact messages={messages} />
          )}
        </div>
      </div>
    </main>
  );
}
