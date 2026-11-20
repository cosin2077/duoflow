import type {
  AnnotationColor,
  AnnotationRecord,
  ResearchAnchorRecord,
} from "@web-assist/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ClipLibrary } from "../research/ClipLibrary";
import { buildClipEntries, type ClipEntry, type ClipFilterState } from "../research/clips";
import { chromeResearchSource, type ResearchSource } from "../research/source";
import { type ActiveTabSource, chromeActiveTabSource, type FollowedTab } from "./active-tab";
import { SidePanelButton } from "./SidePanelUI";

const ANNOTATION_COLORS: readonly AnnotationColor[] = ["yellow", "blue", "green", "pink"];

function nextColor(current: AnnotationColor | undefined): AnnotationColor {
  const index = current ? ANNOTATION_COLORS.indexOf(current) : -1;
  return ANNOTATION_COLORS[(index + 1) % ANNOTATION_COLORS.length] ?? "yellow";
}

function isReadablePageUrl(url: string | undefined): url is string {
  return Boolean(url && /^https?:\/\//iu.test(url));
}

export interface SidePanelClipsViewProps {
  tabSource?: ActiveTabSource | undefined;
  researchSource?: ResearchSource | undefined;
  onAskInChat?: (entry: ClipEntry) => void;
  onOpenConversation?: (conversationId: NonNullable<ClipEntry["conversationId"]>) => void;
}

export function SidePanelClipsView({
  tabSource,
  researchSource = chromeResearchSource,
  onAskInChat,
  onOpenConversation,
}: SidePanelClipsViewProps) {
  const hasChrome = typeof chrome !== "undefined";
  const tabs = tabSource ?? (hasChrome ? chromeActiveTabSource : undefined);
  const [activeTab, setActiveTab] = useState<FollowedTab>();
  const [annotations, setAnnotations] = useState<AnnotationRecord[]>([]);
  const [researchAnchors, setResearchAnchors] = useState<ResearchAnchorRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [filter, setFilter] = useState<ClipFilterState>({
    scope: "page",
    kind: "all",
    query: "",
  });
  const [editingEntry, setEditingEntry] = useState<ClipEntry>();
  const [editingNote, setEditingNote] = useState("");
  const [previewEntry, setPreviewEntry] = useState<ClipEntry>();

  useEffect(() => {
    if (!tabs) return;
    return tabs.follow(setActiveTab);
  }, [tabs]);

  const pageUrl = isReadablePageUrl(activeTab?.url) ? activeTab.url : undefined;

  const refresh = useCallback(async () => {
    if (!pageUrl) {
      setAnnotations([]);
      setResearchAnchors([]);
      setError(undefined);
      return;
    }
    setLoading(true);
    setError(undefined);
    try {
      const library = await researchSource.listLibrary(pageUrl);
      setAnnotations(library.annotations);
      setResearchAnchors(library.researchAnchors);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法读取摘录列表");
    } finally {
      setLoading(false);
    }
  }, [pageUrl, researchSource]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const entries = useMemo(() => {
    if (!pageUrl) return [];
    return buildClipEntries({
      annotations,
      researchAnchors,
      currentPageUrl: pageUrl,
    });
  }, [annotations, pageUrl, researchAnchors]);

  const locateEntry = useCallback(
    (entry: ClipEntry) => {
      if (typeof chrome === "undefined") return;
      if (entry.currentPage && activeTab?.id !== undefined) {
        if (activeTab.windowId !== undefined && chrome.windows?.update) {
          void chrome.windows.update(activeTab.windowId, { focused: true }).catch(() => undefined);
        }
        void chrome.tabs?.update?.(activeTab.id, { active: true }).catch(() => undefined);
        void chrome.tabs
          ?.sendMessage?.(
            activeTab.id,
            {
              type: "web-assist.shell.reveal-clip",
              kind: entry.kind,
              sourceId: entry.sourceId,
            },
            { frameId: 0 },
          )
          .catch(() => undefined);
        return;
      }
      if (chrome.tabs?.create) {
        void chrome.tabs.create({ url: entry.pageKey, active: true }).catch(() => undefined);
      }
    },
    [activeTab?.id, activeTab?.windowId],
  );

  if (!pageUrl) {
    return (
      <section className="wa-sidepanel-clips" aria-label="摘录与高亮">
        <div className="wa-clip-empty">
          当前页面不支持摘录；切换到普通网页后可查看当前页与本站摘录。
        </div>
      </section>
    );
  }

  return (
    <section className="wa-sidepanel-clips" aria-label="摘录与高亮">
      {error ? (
        <div className="wa-sidepanel-load-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => void refresh()}>
            重试
          </button>
        </div>
      ) : null}
      {editingEntry ? (
        <form
          className="wa-clip-editor"
          aria-label="编辑摘录注释"
          onSubmit={(event) => {
            event.preventDefault();
            const target = editingEntry;
            void researchSource
              .updateAnnotation(
                target.sourceId as AnnotationRecord["id"],
                { note: editingNote.trim() },
                target.pageKey,
              )
              .then(() => {
                setEditingEntry(undefined);
                setEditingNote("");
                return refresh();
              })
              .catch((cause) => setError(cause instanceof Error ? cause.message : "保存注释失败"));
          }}
        >
          <p className="wa-clip-quote">{editingEntry.text}</p>
          <textarea
            aria-label="注释内容"
            rows={3}
            value={editingNote}
            onChange={(event) => setEditingNote(event.target.value)}
            placeholder="输入注释内容（留空将还原为纯高亮）"
          />
          <div className="wa-clip-actions">
            <SidePanelButton type="submit" aria-label="保存注释">
              保存注释
            </SidePanelButton>
            <SidePanelButton
              type="button"
              aria-label="取消编辑注释"
              onClick={() => {
                setEditingEntry(undefined);
                setEditingNote("");
              }}
            >
              取消
            </SidePanelButton>
          </div>
        </form>
      ) : null}
      {previewEntry ? (
        <article className="wa-clip-preview" aria-label="摘录详情预览">
          <p className="wa-clip-quote">{previewEntry.text}</p>
          <p className="wa-clip-detail">{previewEntry.detail || "暂无详情"}</p>
          <div className="wa-clip-actions">
            {onAskInChat ? (
              <SidePanelButton
                type="button"
                aria-label="带到对话继续聊"
                onClick={() => {
                  onAskInChat(previewEntry);
                  setPreviewEntry(undefined);
                }}
              >
                带到对话继续聊
              </SidePanelButton>
            ) : null}
            <SidePanelButton
              type="button"
              aria-label="关闭摘录预览"
              onClick={() => setPreviewEntry(undefined)}
            >
              关闭预览
            </SidePanelButton>
          </div>
        </article>
      ) : null}
      {loading && entries.length === 0 ? (
        <div className="wa-clip-empty">正在读取摘录…</div>
      ) : (
        <ClipLibrary
          entries={entries}
          state={filter}
          onStateChange={setFilter}
          onLocate={locateEntry}
          onEditAnnotation={(entry) => {
            setPreviewEntry(undefined);
            setEditingEntry(entry);
            setEditingNote(entry.detail);
          }}
          onCycleAnnotationColor={(entry) => {
            void researchSource
              .updateAnnotation(
                entry.sourceId as AnnotationRecord["id"],
                { color: nextColor(entry.color) },
                entry.pageKey,
              )
              .then(() => refresh())
              .catch((cause) =>
                setError(cause instanceof Error ? cause.message : "切换高亮颜色失败"),
              );
          }}
          onOpenTranslation={(entry) => {
            setEditingEntry(undefined);
            setPreviewEntry(entry);
          }}
          onRetranslate={(entry) => {
            const kind = entry.kind === "explanation" ? "explain" : "translate";
            void researchSource
              .complete(
                kind === "explain"
                  ? { kind, text: entry.text, pageUrl: entry.pageKey }
                  : { kind, text: entry.text, targetLanguage: "zh-CN", pageUrl: entry.pageKey },
              )
              .then((result) =>
                researchSource.updateResearchTranslation(
                  entry.sourceId as ResearchAnchorRecord["id"],
                  { content: result.text, model: result.model },
                  entry.pageKey,
                ),
              )
              .then(() => refresh())
              .catch((cause) => setError(cause instanceof Error ? cause.message : "重新生成失败"));
          }}
          onOpenConversation={(entry) => {
            if (entry.conversationId && onOpenConversation) {
              onOpenConversation(entry.conversationId);
              return;
            }
            onAskInChat?.(entry);
          }}
          onDelete={(entry) => {
            const operation =
              entry.kind === "highlight" || entry.kind === "note"
                ? researchSource.deleteAnnotation(
                    entry.sourceId as AnnotationRecord["id"],
                    entry.pageKey,
                  )
                : researchSource.deleteResearchAnchor(
                    entry.sourceId as ResearchAnchorRecord["id"],
                    entry.pageKey,
                  );
            void operation
              .then(() => {
                if (editingEntry?.id === entry.id) setEditingEntry(undefined);
                if (previewEntry?.id === entry.id) setPreviewEntry(undefined);
                return refresh();
              })
              .catch((cause) => setError(cause instanceof Error ? cause.message : "删除摘录失败"));
          }}
        />
      )}
    </section>
  );
}
