import {
  ExternalLink,
  Eye,
  Highlighter,
  Languages,
  MessageSquare,
  MessagesSquare,
  Pencil,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import { type ClipEntry, type ClipFilterState, type ClipKind, filterClipEntries } from "./clips";

export interface ClipLibraryProps {
  entries: readonly ClipEntry[];
  state: ClipFilterState;
  onStateChange(state: ClipFilterState): void;
  onLocate(entry: ClipEntry): void;
  onEditAnnotation(entry: ClipEntry): void;
  onCycleAnnotationColor(entry: ClipEntry): void;
  onOpenTranslation(entry: ClipEntry): void;
  onRetranslate(entry: ClipEntry): void;
  onOpenConversation(entry: ClipEntry): void;
  onDelete(entry: ClipEntry): void;
}

const kindLabels: Record<ClipKind, string> = {
  highlight: "高亮",
  note: "注释",
  translation: "翻译",
  explanation: "解释",
  conversation: "问 Agent",
};

const kindIcons = {
  highlight: Highlighter,
  note: MessageSquare,
  translation: Languages,
  explanation: Sparkles,
  conversation: MessagesSquare,
} satisfies Record<ClipKind, typeof Highlighter>;

function sourceLabel(pageKey: string) {
  const url = new URL(pageKey);
  return `${url.pathname || "/"}${url.search}`;
}

function ClipAction({
  label,
  children,
  onClick,
}: {
  label: string;
  children: React.ReactNode;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className="wa-clip-action"
      aria-label={label}
      data-tip={label.split("：", 1)[0]}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function ClipLibrary({
  entries,
  state,
  onStateChange,
  onLocate,
  onEditAnnotation,
  onCycleAnnotationColor,
  onOpenTranslation,
  onRetranslate,
  onOpenConversation,
  onDelete,
}: ClipLibraryProps) {
  const [deletingId, setDeletingId] = useState<string>();
  const visible = filterClipEntries(entries, state);
  return (
    <div className="wa-clip-pane">
      <div className="wa-clip-tools">
        <fieldset className="wa-clip-tools-row">
          <legend className="wa-sr-only">摘录范围</legend>
          {(
            [
              ["page", "当前页面"],
              ["site", "当前网站"],
            ] as const
          ).map(([scope, label]) => (
            <button
              key={scope}
              type="button"
              className={`wa-clip-segment${state.scope === scope ? " is-active" : ""}`}
              aria-pressed={state.scope === scope}
              onClick={() => onStateChange({ ...state, scope })}
            >
              {label}
            </button>
          ))}
        </fieldset>
        <input
          type="search"
          className="wa-clip-search"
          aria-label="搜索摘录"
          placeholder="搜索摘录"
          value={state.query}
          onChange={(event) => onStateChange({ ...state, query: event.target.value })}
        />
        <fieldset className="wa-clip-tools-row">
          <legend className="wa-sr-only">摘录类型</legend>
          {(
            [
              ["all", "全部"],
              ["highlight", "高亮"],
              ["note", "注释"],
              ["translation", "翻译"],
              ["explanation", "解释"],
              ["conversation", "问 Agent"],
            ] as const
          ).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              className={`wa-clip-segment${state.kind === kind ? " is-active" : ""}`}
              aria-pressed={state.kind === kind}
              onClick={() => onStateChange({ ...state, kind })}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="wa-clip-list">
        {visible.length === 0 ? (
          <div className="wa-clip-empty">
            {state.query.trim() ? "没有匹配的摘录" : "当前范围暂无摘录"}
          </div>
        ) : (
          visible.map((entry) => {
            const KindIcon = kindIcons[entry.kind];
            const typeLabel = kindLabels[entry.kind];
            const locateLabel = `${entry.currentPage ? "定位原文" : "打开来源页"}：${entry.text}`;
            return (
              <article className={`wa-clip-item is-${entry.kind}`} key={entry.id}>
                <div className="wa-clip-type">
                  <span
                    className={`wa-clip-type-icon${entry.color ? ` is-${entry.color}` : ""}`}
                    aria-hidden="true"
                  >
                    <KindIcon size={13} />
                  </span>
                  <span>{typeLabel}</span>
                </div>
                <div className="wa-clip-quote">{entry.text || "（无原文）"}</div>
                <div className="wa-clip-detail">
                  {entry.detail || (entry.kind === "highlight" ? "纯高亮" : "暂无详情")}
                </div>
                <div className="wa-clip-meta">
                  <span title={entry.pageKey}>{sourceLabel(entry.pageKey)}</span>
                  {entry.kind === "conversation" && entry.conversationAvailable === false ? (
                    <span className="wa-clip-state">会话已失效</span>
                  ) : entry.currentPage && entry.locatable === false ? (
                    <span className="wa-clip-state">原文已变化</span>
                  ) : null}
                  <time dateTime={new Date(entry.createdAt).toISOString()}>
                    {new Intl.DateTimeFormat("zh-CN", {
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    }).format(entry.createdAt)}
                  </time>
                </div>
                <div className="wa-clip-actions">
                  <ClipAction label={locateLabel} onClick={() => onLocate(entry)}>
                    {entry.currentPage ? <Eye size={13} /> : <ExternalLink size={13} />}
                  </ClipAction>
                  {entry.kind === "highlight" ? (
                    <>
                      <ClipAction
                        label={`切换颜色：${entry.text}`}
                        onClick={() => onCycleAnnotationColor(entry)}
                      >
                        <Highlighter size={13} />
                      </ClipAction>
                      <ClipAction
                        label={`添加注释：${entry.text}`}
                        onClick={() => onEditAnnotation(entry)}
                      >
                        <MessageSquare size={13} />
                      </ClipAction>
                    </>
                  ) : null}
                  {entry.kind === "note" ? (
                    <ClipAction
                      label={`编辑注释：${entry.text}`}
                      onClick={() => onEditAnnotation(entry)}
                    >
                      <Pencil size={13} />
                    </ClipAction>
                  ) : null}
                  {entry.kind === "translation" || entry.kind === "explanation" ? (
                    <>
                      <ClipAction
                        label={`查看${entry.kind === "explanation" ? "解释" : "翻译"}：${entry.text}`}
                        onClick={() => onOpenTranslation(entry)}
                      >
                        <Eye size={13} />
                      </ClipAction>
                      <ClipAction
                        label={`重新${entry.kind === "explanation" ? "解释" : "翻译"}：${entry.text}`}
                        onClick={() => onRetranslate(entry)}
                      >
                        <RefreshCw size={13} />
                      </ClipAction>
                    </>
                  ) : null}
                  {entry.kind === "conversation" && entry.conversationAvailable !== false ? (
                    <ClipAction
                      label={`打开会话：${entry.text}`}
                      onClick={() => onOpenConversation(entry)}
                    >
                      <MessagesSquare size={13} />
                    </ClipAction>
                  ) : null}
                  <ClipAction
                    label={`删除${typeLabel}：${entry.text}`}
                    onClick={() => setDeletingId(entry.id)}
                  >
                    <Trash2 size={13} />
                  </ClipAction>
                </div>
                {deletingId === entry.id ? (
                  <div className="wa-clip-confirm" role="alert">
                    <span>
                      {entry.kind === "conversation"
                        ? "确认删除这条问 Agent 记录及其绑定的完整主会话？此操作会移除该会话的全部记录。"
                        : `确认删除这条${typeLabel}记录？`}
                    </span>
                    <button type="button" onClick={() => setDeletingId(undefined)}>
                      取消
                    </button>
                    <button
                      type="button"
                      aria-label={`确认删除${typeLabel}：${entry.text}`}
                      onClick={() => {
                        onDelete(entry);
                        setDeletingId(undefined);
                      }}
                    >
                      删除
                    </button>
                  </div>
                ) : null}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
