import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FolderOpen,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";

import {
  chromeGlobalJsonManagerSource,
  type GlobalJsonEntry,
  type GlobalJsonManagerSource,
  type GlobalJsonNamespace,
  type GlobalJsonPage,
  type GlobalJsonPageItem,
} from "./global-json-source";

const PAGE_SIZE = 20;
const PREVIEW_CHARS = 8_000;
const DOWNLOAD_CHARS = 20_000;

interface PreviewState {
  namespace: string;
  key: string;
  content: string;
  nextOffset: number | null;
  totalChars: number;
  revision: string;
  loading: boolean;
  error: string;
}

function isEntry(item: GlobalJsonPageItem): item is GlobalJsonEntry {
  return "key" in item;
}

function formatDate(timestamp: number): string {
  return timestamp > 0 ? new Date(timestamp).toLocaleString() : "未知时间";
}

function downloadJson(filename: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "application/json;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function GlobalJsonManagerView({
  source = chromeGlobalJsonManagerSource,
}: {
  source?: GlobalJsonManagerSource;
}) {
  const [namespace, setNamespace] = useState("");
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [page, setPage] = useState<GlobalJsonPage>();
  const [namespacePage, setNamespacePage] = useState<GlobalJsonNamespace[]>([]);
  const [itemCount, setItemCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<GlobalJsonEntry | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const pageRequest = query
      ? source.search(query, namespace || undefined, offset, PAGE_SIZE)
      : namespace
        ? source.listEntries(namespace, offset, PAGE_SIZE)
        : source.listNamespaces(offset, PAGE_SIZE);
    void Promise.all([source.info(), pageRequest])
      .then(([info, nextPage]) => {
        if (!active) return;
        setItemCount(info.itemCount);
        setPage(nextPage);
        setNamespacePage(
          !namespace && !query
            ? nextPage.items.filter((item): item is GlobalJsonNamespace => !isEntry(item))
            : [],
        );
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "无法读取全局 JSON");
        setPage(undefined);
        setNamespacePage([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [namespace, offset, query, refreshRevision, source]);

  const refresh = () => {
    setPreview(null);
    setPendingDelete(null);
    setStatus("");
    setRefreshRevision((revision) => revision + 1);
  };

  const loadPreview = async (target: PreviewState, requestedOffset: number) => {
    setPreview((current) => ({
      ...target,
      ...(current?.namespace === target.namespace && current.key === target.key
        ? { content: current.content, revision: current.revision, totalChars: current.totalChars }
        : {}),
      loading: true,
      error: "",
    }));
    try {
      const result = await source.read(target.namespace, target.key, requestedOffset, PREVIEW_CHARS);
      setPreview((current) => {
        if (current?.namespace !== target.namespace || current.key !== target.key) return current;
        if (current.revision && current.revision !== result.revision) {
          return {
            ...current,
            content: "",
            nextOffset: null,
            loading: false,
            error: "条目已更新，请刷新列表后重新预览",
          };
        }
        return {
          ...current,
          content: requestedOffset === 0 ? result.content : `${current.content}${result.content}`,
          nextOffset: result.nextOffset,
          totalChars: result.totalChars,
          revision: result.revision,
          loading: false,
          error: "",
        };
      });
    } catch (cause) {
      setPreview((current) =>
        current?.namespace === target.namespace && current.key === target.key
          ? {
              ...current,
              loading: false,
              error: cause instanceof Error ? cause.message : "预览失败",
            }
          : current,
      );
    }
  };

  const downloadEntry = async (entry: GlobalJsonEntry) => {
    setStatus("");
    setError("");
    let content = "";
    let offset = 0;
    let revision = "";
    while (true) {
      const result = await source.read(entry.namespace, entry.key, offset, DOWNLOAD_CHARS);
      if (revision && revision !== result.revision) {
        throw new Error("下载期间条目发生变化，请刷新列表后重试");
      }
      revision = result.revision;
      content += result.content;
      if (result.nextOffset === null) break;
      offset = result.nextOffset;
    }
    if (revision !== entry.revision) throw new Error("条目已更新，请刷新列表后重试");
    const filename = entry.key.toLowerCase().endsWith(".json") ? entry.key : `${entry.key}.json`;
    downloadJson(filename, content);
    setStatus(`已下载 ${entry.namespace} / ${entry.key}`);
  };

  const confirmDelete = async () => {
    const entry = pendingDelete;
    if (!entry || deleting) return;
    setDeleting(true);
    setError("");
    setStatus("");
    try {
      await source.remove(entry.namespace, entry.key, entry.revision);
      if (preview?.namespace === entry.namespace && preview.key === entry.key) setPreview(null);
      setPendingDelete(null);
      setStatus(`已删除 ${entry.namespace} / ${entry.key}`);
      setRefreshRevision((revision) => revision + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  const entries = (page?.items ?? []).filter(isEntry);
  const nextOffset = page?.nextOffset ?? null;
  const showingEntries = namespace.length > 0 || query.length > 0;

  return (
    <section className="wa-global-json-manager" aria-label="全局共享 JSON 管理">
      <header className="wa-global-json-heading">
        <div>
          <h3>全局共享 JSON</h3>
          <p>{itemCount} 条 JSON · {namespacePage.length || page?.total || 0} 个当前结果</p>
        </div>
        <button type="button" className="wa-icon-button" title="刷新" aria-label="刷新全局 JSON" onClick={refresh}>
          <RefreshCw aria-hidden="true" />
        </button>
      </header>
      <form
        className="wa-global-json-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setOffset(0);
          setQuery(queryDraft.trim());
          setPreview(null);
        }}
      >
        {namespace ? (
          <button
            type="button"
            className="wa-global-json-back"
            onClick={() => {
              setNamespace("");
              setOffset(0);
              setPreview(null);
            }}
          >
            <ChevronLeft aria-hidden="true" />
            全部空间
          </button>
        ) : null}
        <label className="wa-global-json-search">
          <Search aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索共享 JSON"
            placeholder={namespace ? "搜索键名或说明" : "搜索空间、键名或说明"}
            value={queryDraft}
            onChange={(event) => setQueryDraft(event.currentTarget.value)}
          />
        </label>
        <button type="submit" className="wa-global-json-command">
          搜索
        </button>
        {query ? (
          <button
            type="button"
            className="wa-global-json-command"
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
      {error ? <p className="wa-global-json-error" role="alert">{error}</p> : null}
      {status ? <p className="wa-global-json-status" role="status">{status}</p> : null}
      {loading ? (
        <p className="wa-global-json-empty" role="status">正在读取…</p>
      ) : error && !page ? null : !page?.items.length ? (
        <p className="wa-global-json-empty">{query ? "没有匹配项" : "没有共享 JSON 条目"}</p>
      ) : (
        <div className="wa-global-json-list">
          {showingEntries
            ? entries.map((entry) => (
                <article className="wa-global-json-row" key={`${entry.namespace}/${entry.key}`}>
                  <div className="wa-global-json-details">
                    <strong>{entry.key}</strong>
                    <span>{entry.description || entry.namespace}</span>
                    <small>
                      {entry.size.toLocaleString()} 字符 · 修订 {entry.revision} · {formatDate(entry.updatedAt)}
                    </small>
                    {query && !namespace ? <small>{entry.namespace}</small> : null}
                  </div>
                  <div className="wa-global-json-actions">
                    <button
                      type="button"
                      className="wa-icon-button"
                      title="预览 JSON"
                      aria-label={`预览 ${entry.namespace} / ${entry.key}`}
                      aria-expanded={preview?.namespace === entry.namespace && preview.key === entry.key}
                      onClick={() => {
                        if (preview?.namespace === entry.namespace && preview.key === entry.key) {
                          setPreview(null);
                          return;
                        }
                        const initial: PreviewState = {
                          namespace: entry.namespace,
                          key: entry.key,
                          content: "",
                          nextOffset: 0,
                          totalChars: entry.size,
                          revision: "",
                          loading: false,
                          error: "",
                        };
                        void loadPreview(initial, 0);
                      }}
                    >
                      <Eye aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="wa-icon-button"
                      title="下载完整 JSON"
                      aria-label={`下载 ${entry.namespace} / ${entry.key}`}
                      onClick={() => {
                        void downloadEntry(entry).catch((cause: unknown) =>
                          setError(cause instanceof Error ? cause.message : "下载失败"),
                        );
                      }}
                    >
                      <Download aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="wa-icon-button is-danger"
                      title="删除共享 JSON"
                      aria-label={`删除 ${entry.namespace} / ${entry.key}`}
                      onClick={() => setPendingDelete(entry)}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  </div>
                  {preview?.namespace === entry.namespace && preview.key === entry.key ? (
                    <div className="wa-global-json-preview">
                      <pre>{preview.content || (preview.loading ? "正在读取…" : "")}</pre>
                      <div>
                        <span role={preview.error ? "alert" : "status"}>
                          {preview.error || `${preview.content.length} / ${preview.totalChars} 字符`}
                        </span>
                        {preview.nextOffset !== null && !preview.error ? (
                          <button
                            type="button"
                            className="wa-global-json-command"
                            disabled={preview.loading}
                            onClick={() => void loadPreview(preview, preview.nextOffset ?? 0)}
                          >
                            {preview.loading ? "读取中…" : "加载更多"}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </article>
              ))
            : namespacePage.map((space) => (
                <article className="wa-global-json-row" key={space.namespace}>
                  <div className="wa-global-json-details">
                    <strong>{space.namespace}</strong>
                    <span>{space.description || "无说明"}</span>
                    <small>{space.count} 条 JSON</small>
                  </div>
                  <div className="wa-global-json-actions">
                    <button
                      type="button"
                      className="wa-icon-button"
                      title={`打开 ${space.namespace}`}
                      aria-label={`打开 ${space.namespace}`}
                      onClick={() => {
                        setNamespace(space.namespace);
                        setOffset(0);
                        setQuery("");
                        setQueryDraft("");
                        setPreview(null);
                      }}
                    >
                      <FolderOpen aria-hidden="true" />
                    </button>
                  </div>
                </article>
              ))}
        </div>
      )}
      <nav className="wa-global-json-pagination" aria-label="共享 JSON 分页">
        <button
          type="button"
          className="wa-icon-button"
          title="上一页"
          aria-label="上一页"
          disabled={offset === 0 || loading}
          onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <span>
          {page && page.total > 0 ? `${offset + 1}-${Math.min(offset + PAGE_SIZE, page.total)} / ${page.total}` : "0"}
        </span>
        <button
          type="button"
          className="wa-icon-button"
          title="下一页"
          aria-label="下一页"
          disabled={nextOffset === null || loading}
          onClick={() => {
            if (nextOffset !== null) setOffset(nextOffset);
          }}
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </nav>
      {pendingDelete ? (
        <div className="wa-global-json-confirm" role="alertdialog" aria-modal="true" aria-label="确认删除共享 JSON">
          <p>将从所有站点永久删除「{pendingDelete.namespace} / {pendingDelete.key}」，此操作不可恢复。</p>
          <div>
            <button type="button" className="wa-global-json-command" disabled={deleting} onClick={() => setPendingDelete(null)}>
              取消
            </button>
            <button type="button" className="wa-global-json-command is-danger" disabled={deleting} onClick={() => void confirmDelete()}>
              {deleting ? "删除中…" : "永久删除"}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
