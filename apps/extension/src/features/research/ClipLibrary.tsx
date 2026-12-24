import type { StaticMessageKey } from "@duoflow/i18n";
import {
  ExternalLink,
  Eye,
  Highlighter,
  Languages,
  LocateFixed,
  MessageSquare,
  MessagesSquare,
  Pencil,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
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

const kindLabelKeys: Record<ClipKind, StaticMessageKey> = {
  highlight: "selection.highlight",
  note: "selection.note",
  translation: "selection.translate",
  explanation: "selection.explain",
  conversation: "selection.askAgent",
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
      data-tip={label.split(/[：:]/u, 1)[0]}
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
  const { locale, t } = useI18n();
  const [deletingId, setDeletingId] = useState<string>();
  const visible = filterClipEntries(entries, state);
  return (
    <div className="wa-clip-pane">
      <div className="wa-clip-tools">
        <fieldset className="wa-clip-tools-row">
          <legend className="wa-sr-only">{t("clipLib.scopeAria")}</legend>
          {(
            [
              ["page", t("clipLib.scopePage")],
              ["site", t("clipLib.scopeSite")],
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
          aria-label={t("clipLib.search")}
          placeholder={t("clipLib.search")}
          value={state.query}
          onChange={(event) => onStateChange({ ...state, query: event.target.value })}
        />
        <fieldset className="wa-clip-tools-row">
          <legend className="wa-sr-only">{t("clipLib.kindAria")}</legend>
          {(
            [
              ["all", t("clipLib.kindAll")],
              ["highlight", t("selection.highlight")],
              ["note", t("selection.note")],
              ["translation", t("selection.translate")],
              ["explanation", t("selection.explain")],
              ["conversation", t("selection.askAgent")],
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
            <div>{state.query.trim() ? t("clipLib.emptySearch") : t("clipLib.emptyScope")}</div>
            {!state.query.trim() ? (
              <p
                style={{
                  margin: "6px 0 0",
                  fontSize: "12px",
                  color: "var(--wa-ink-muted, var(--wa-ink-soft))",
                  lineHeight: 1.5,
                }}
              >
                {t("clipLib.emptyScopeHint")}
              </p>
            ) : null}
          </div>
        ) : (
          visible.map((entry) => {
            const KindIcon = kindIcons[entry.kind];
            const typeLabel = t(kindLabelKeys[entry.kind]);
            const locateLabel = `${entry.currentPage ? t("clipLib.locate") : t("clipLib.openSource")}: ${entry.text}`;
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
                <div className="wa-clip-quote">{entry.text || t("clipLib.noText")}</div>
                <div className="wa-clip-detail">
                  {entry.detail ||
                    (entry.kind === "highlight" ? t("clipLib.highlightOnly") : t("clips.noDetail"))}
                </div>
                <div className="wa-clip-meta">
                  <span title={entry.pageKey}>{sourceLabel(entry.pageKey)}</span>
                  {entry.kind === "conversation" && entry.conversationAvailable === false ? (
                    <span className="wa-clip-state">{t("clipLib.chatExpired")}</span>
                  ) : entry.currentPage && entry.locatable === false ? (
                    <span className="wa-clip-state">{t("clipLib.textChanged")}</span>
                  ) : null}
                  <time dateTime={new Date(entry.createdAt).toISOString()}>
                    {new Intl.DateTimeFormat(locale, {
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    }).format(entry.createdAt)}
                  </time>
                </div>
                <div className="wa-clip-actions">
                  <ClipAction label={locateLabel} onClick={() => onLocate(entry)}>
                    {entry.currentPage ? <LocateFixed size={13} /> : <ExternalLink size={13} />}
                  </ClipAction>
                  {entry.kind === "highlight" ? (
                    <>
                      <ClipAction
                        label={t("clipLib.cycleColor", { text: entry.text })}
                        onClick={() => onCycleAnnotationColor(entry)}
                      >
                        <Highlighter size={13} />
                      </ClipAction>
                      <ClipAction
                        label={t("clipLib.addNote", { text: entry.text })}
                        onClick={() => onEditAnnotation(entry)}
                      >
                        <MessageSquare size={13} />
                      </ClipAction>
                    </>
                  ) : null}
                  {entry.kind === "note" ? (
                    <ClipAction
                      label={t("clipLib.editNote", { text: entry.text })}
                      onClick={() => onEditAnnotation(entry)}
                    >
                      <Pencil size={13} />
                    </ClipAction>
                  ) : null}
                  {entry.kind === "translation" || entry.kind === "explanation" ? (
                    <>
                      <ClipAction
                        label={t("clipLib.viewDetail", { text: entry.text })}
                        onClick={() => onOpenTranslation(entry)}
                      >
                        <Eye size={13} />
                      </ClipAction>
                      <ClipAction
                        label={t("clipLib.regenerate", { text: entry.text })}
                        onClick={() => onRetranslate(entry)}
                      >
                        <RefreshCw size={13} />
                      </ClipAction>
                    </>
                  ) : null}
                  {entry.kind === "conversation" && entry.conversationAvailable !== false ? (
                    <ClipAction
                      label={t("clipLib.openChat", { text: entry.text })}
                      onClick={() => onOpenConversation(entry)}
                    >
                      <MessagesSquare size={13} />
                    </ClipAction>
                  ) : null}
                  <ClipAction
                    label={t("clipLib.delete", { text: entry.text })}
                    onClick={() => setDeletingId(entry.id)}
                  >
                    <Trash2 size={13} />
                  </ClipAction>
                </div>
                {deletingId === entry.id ? (
                  <div className="wa-clip-confirm" role="alert">
                    <span>
                      {entry.kind === "conversation"
                        ? t("clipLib.confirmDeleteChat")
                        : t("clipLib.confirmDeleteItem", { type: typeLabel })}
                    </span>
                    <button type="button" onClick={() => setDeletingId(undefined)}>
                      {t("common.cancel")}
                    </button>
                    <button
                      type="button"
                      aria-label={t("clipLib.delete", { text: entry.text })}
                      onClick={() => {
                        onDelete(entry);
                        setDeletingId(undefined);
                      }}
                    >
                      {t("common.delete")}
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
