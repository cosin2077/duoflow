import { ChevronLeft, ChevronRight, Download, Eye, RefreshCw, Search, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SettingsField, SettingsRow, SettingsSection, useSettingsDesign } from "./SettingsDesign";

import {
  chromeSharedStoreManagerSource,
  type SharedStoreItem,
  type SharedStoreManagerSource,
  type SharedStorePage,
} from "./shared-store-source";

const PAGE_SIZE = 20;
const READ_SIZE = 8_000;

interface PreviewState {
  id: string;
  content: string;
  nextOffset: number | null;
  totalChars: number;
  revision: string;
  loading: boolean;
  error: string;
}

function itemName(item: SharedStoreItem) {
  return item.kind === "data" ? item.key : item.title;
}

function itemId(item: SharedStoreItem) {
  return `${item.kind}/${item.namespace}/${itemName(item)}`;
}

function formatDate(timestamp: number) {
  return timestamp > 0 ? new Date(timestamp).toLocaleString() : "未知时间";
}

function saveDownload(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename.replace(/[\\/:*?"<>|]/gu, "_").slice(0, 180);
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function SharedStoreManagerView({
  source = chromeSharedStoreManagerSource,
}: {
  source?: SharedStoreManagerSource;
}) {
  const sidepanel = useSettingsDesign();
  const [kind, setKind] = useState<"data" | "memo">("data");
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [info, setInfo] = useState<{
    bytes: number;
    maxBytes: number;
    dataCount: number;
    memoCount: number;
  }>();
  const [page, setPage] = useState<SharedStorePage>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SharedStoreItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const latestRevision = useRef(refreshRevision);
  latestRevision.current = refreshRevision;

  useEffect(() => {
    let active = true;
    const requestRevision = refreshRevision;
    setLoading(true);
    setError("");
    void Promise.all([source.info(), source.list(kind, query || undefined, offset, PAGE_SIZE)])
      .then(([nextInfo, nextPage]) => {
        if (!active || latestRevision.current !== requestRevision) return;
        setInfo(nextInfo);
        setPage(nextPage);
      })
      .catch((cause: unknown) => {
        if (!active || latestRevision.current !== requestRevision) return;
        setError(cause instanceof Error ? cause.message : "无法读取共享资料");
        setPage(undefined);
      })
      .finally(() => {
        if (active && latestRevision.current === requestRevision) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [kind, offset, query, refreshRevision, source]);

  const refresh = () => {
    setPreview(null);
    setPendingDelete(null);
    setStatus("");
    setRefreshRevision((revision) => revision + 1);
  };

  const readPage = async (
    item: SharedStoreItem,
    requestedOffset: number,
    current?: PreviewState,
  ) => {
    const id = itemId(item);
    setPreview({
      id,
      content: current?.content ?? "",
      nextOffset: current?.nextOffset ?? 0,
      totalChars: current?.totalChars ?? 0,
      revision: current?.revision ?? "",
      loading: true,
      error: "",
    });
    try {
      const result = await source.read(item, requestedOffset, READ_SIZE);
      setPreview((state) => {
        if (state?.id !== id) return state;
        if (state.revision && state.revision !== result.revision) {
          return {
            ...state,
            content: "",
            nextOffset: null,
            loading: false,
            error: "条目已更新，请刷新后重新预览",
          };
        }
        return {
          ...state,
          content: requestedOffset === 0 ? result.content : `${state.content}${result.content}`,
          nextOffset: result.nextOffset,
          totalChars: result.totalChars,
          revision: result.revision,
          loading: false,
        };
      });
    } catch (cause) {
      setPreview((state) =>
        state?.id === id
          ? {
              ...state,
              loading: false,
              error: cause instanceof Error ? cause.message : "读取失败",
            }
          : state,
      );
    }
  };

  const download = async (item: SharedStoreItem) => {
    setStatus("");
    setError("");
    let content = "";
    let offset = 0;
    let revision = "";
    while (true) {
      const result = await source.read(item, offset, 20_000);
      if (revision && revision !== result.revision)
        throw new Error("下载期间条目发生变化，请刷新后重试");
      revision = result.revision;
      content += result.content;
      if (result.nextOffset === null) break;
      offset = result.nextOffset;
    }
    if (revision !== item.revision) throw new Error("条目已更新，请刷新后重试");
    const extension = item.kind === "data" ? ".json" : ".txt";
    const name = itemName(item);
    saveDownload(name.endsWith(extension) ? name : `${name}${extension}`, content);
    setStatus(`已下载 ${item.namespace} / ${name}`);
  };

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    setError("");
    setStatus("");
    try {
      await source.remove(pendingDelete);
      if (preview?.id === itemId(pendingDelete)) setPreview(null);
      setPendingDelete(null);
      setStatus(`已删除 ${pendingDelete.namespace} / ${itemName(pendingDelete)}`);
      setRefreshRevision((revision) => revision + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  const nextOffset = page?.nextOffset ?? null;
  const items = page?.items ?? [];
  const categoryTabs = (
    <div className="wa-shared-store-tabs" role="tablist" aria-label="资料类型">
      <button
        type="button"
        role="tab"
        aria-selected={kind === "data"}
        className="wa-shared-store-command"
        onClick={() => {
          setKind("data");
          setOffset(0);
          setPreview(null);
        }}
      >
        结构化数据
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={kind === "memo"}
        className="wa-shared-store-command"
        onClick={() => {
          setKind("memo");
          setOffset(0);
          setPreview(null);
        }}
      >
        备忘录
      </button>
    </div>
  );
  const searchToolbar = (
    <form
      className="wa-shared-store-toolbar"
      onSubmit={(event) => {
        event.preventDefault();
        setOffset(0);
        setQuery(queryDraft.trim());
        setPreview(null);
      }}
    >
      <label className="wa-shared-store-search">
        <Search aria-hidden="true" />
        <input
          id={sidepanel ? "wa-shared-store-search-input" : undefined}
          type="search"
          aria-label={kind === "data" ? "搜索共享数据" : "搜索备忘录"}
          placeholder={kind === "data" ? "搜索键名或说明" : "搜索标题、说明或正文"}
          value={queryDraft}
          onChange={(event) => setQueryDraft(event.currentTarget.value)}
        />
      </label>
      <button type="submit" className={sidepanel ? "wa-set-btn" : "wa-shared-store-command"}>
        搜索
      </button>
      {query ? (
        <button
          type="button"
          className={sidepanel ? "wa-set-btn" : "wa-shared-store-command"}
          onClick={() => {
            setQueryDraft("");
            setQuery("");
            setOffset(0);
          }}
        >
          清除
        </button>
      ) : null}
    </form>
  );

  return (
    <SettingsSection
      className="wa-shared-store-manager"
      title="共享资料"
      aria-label="共享资料管理"
      data-shared-store-manager=""
      heading={
        <header className="wa-shared-store-heading">
          <div>
            <h3>共享资料</h3>
            <p>
              {info
                ? `${info.dataCount} 项数据 · ${info.memoCount} 篇备忘录 · ${(info.bytes / 1024).toFixed(1)} / ${(info.maxBytes / 1024).toFixed(0)} KiB`
                : "读取中"}
            </p>
          </div>
          <button
            type="button"
            className="wa-icon-button"
            data-tip="刷新"
            aria-label="刷新共享资料"
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" />
          </button>
        </header>
      }
    >
      {sidepanel ? (
        <SettingsRow
          title="当前占用"
          description={
            info
              ? `${info.dataCount} 项数据 · ${info.memoCount} 篇备忘录 · ${(info.bytes / 1024).toFixed(1)} KiB`
              : "读取中"
          }
        >
          <button type="button" className="wa-set-btn" aria-label="刷新共享资料" onClick={refresh}>
            <RefreshCw aria-hidden="true" />
            刷新
          </button>
        </SettingsRow>
      ) : null}

      {sidepanel ? <SettingsRow title="资料类型">{categoryTabs}</SettingsRow> : categoryTabs}
      {sidepanel ? (
        <SettingsField label="搜索资料" id="wa-shared-store-search-input">
          {searchToolbar}
        </SettingsField>
      ) : (
        searchToolbar
      )}
      {error ? (
        <p className="wa-shared-store-error" role="alert">
          {error}
        </p>
      ) : null}
      {status ? (
        <p className="wa-shared-store-status" role="status">
          {status}
        </p>
      ) : null}
      {loading ? (
        <p className="wa-shared-store-empty" role="status">
          正在读取…
        </p>
      ) : !items.length ? (
        <p className="wa-shared-store-empty">{query ? "没有匹配项" : "没有共享资料"}</p>
      ) : (
        <div className="wa-shared-store-list">
          {items.map((item) => {
            const id = itemId(item);
            const name = itemName(item);
            return (
              <article className="wa-shared-store-row" key={id}>
                <div className="wa-shared-store-details">
                  <strong>{name}</strong>
                  <span>{item.description || item.namespace}</span>
                  <small>
                    {item.namespace} · {item.bytes.toLocaleString()} B ·{" "}
                    {formatDate(item.updatedAt)}
                  </small>
                  {item.kind === "memo" && item.snippet ? <small>{item.snippet}</small> : null}
                </div>
                <div className="wa-shared-store-actions">
                  <button
                    type="button"
                    className="wa-icon-button"
                    data-tip="预览"
                    aria-label={`预览 ${name}`}
                    aria-expanded={preview?.id === id}
                    onClick={() => {
                      if (preview?.id === id) setPreview(null);
                      else void readPage(item, 0);
                    }}
                  >
                    <Eye aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wa-icon-button"
                    data-tip="下载完整内容"
                    aria-label={`下载 ${name}`}
                    onClick={() => {
                      void download(item).catch((cause: unknown) =>
                        setError(cause instanceof Error ? cause.message : "下载失败"),
                      );
                    }}
                  >
                    <Download aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wa-icon-button is-danger"
                    data-tip="删除"
                    aria-label={`删除 ${name}`}
                    onClick={() => setPendingDelete(item)}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
                {preview?.id === id ? (
                  <div className="wa-shared-store-preview">
                    <pre>{preview.content || (preview.loading ? "正在读取…" : "")}</pre>
                    <div>
                      <span role={preview.error ? "alert" : "status"}>
                        {preview.error || `${preview.content.length} / ${preview.totalChars} 字符`}
                      </span>
                      {preview.nextOffset !== null && !preview.error ? (
                        <button
                          type="button"
                          className="wa-shared-store-command"
                          disabled={preview.loading}
                          onClick={() => void readPage(item, preview.nextOffset ?? 0, preview)}
                        >
                          {preview.loading ? "读取中…" : "加载更多"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
      {(page?.total ?? 0) > PAGE_SIZE ? (
        <nav className="wa-shared-store-pagination" aria-label="共享资料分页">
          <button
            type="button"
            className="wa-icon-button"
            data-tip="上一页"
            aria-label="上一页"
            disabled={offset === 0 || loading}
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
          >
            <ChevronLeft aria-hidden="true" />
          </button>
          <span>{`${offset + 1}-${Math.min(offset + PAGE_SIZE, page?.total ?? 0)} / ${page?.total ?? 0}`}</span>
          <button
            type="button"
            className="wa-icon-button"
            data-tip="下一页"
            aria-label="下一页"
            disabled={nextOffset === null || loading}
            onClick={() => {
              if (nextOffset !== null) setOffset(nextOffset);
            }}
          >
            <ChevronRight aria-hidden="true" />
          </button>
        </nav>
      ) : null}
      {pendingDelete ? (
        <div
          className="wa-shared-store-confirm"
          role="alertdialog"
          aria-modal="true"
          aria-label="确认删除共享资料"
        >
          <p>
            删除「{pendingDelete.namespace} / {itemName(pendingDelete)}」后，所有站点将无法再读取。
          </p>
          <div>
            <button
              type="button"
              className="wa-shared-store-command"
              disabled={deleting}
              onClick={() => setPendingDelete(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="wa-shared-store-command is-danger"
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              {deleting ? "删除中…" : "确认删除"}
            </button>
          </div>
        </div>
      ) : null}
    </SettingsSection>
  );
}
