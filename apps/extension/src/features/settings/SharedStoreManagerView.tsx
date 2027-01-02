import { ChevronLeft, ChevronRight, Download, Eye, RefreshCw, Search, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { downloadBlob } from "../../platform/download";
import { useI18n } from "../../platform/i18n/I18nContext";
import { Spinner } from "../../platform/ui/Spinner";
import { SettingsSection } from "./SettingsDesign";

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

function formatDate(timestamp: number, isZh = true) {
  return timestamp > 0 ? new Date(timestamp).toLocaleString() : isZh ? "未知时间" : "Unknown time";
}

function saveDownload(filename: string, content: string) {
  downloadBlob(
    new Blob([content], { type: "application/json;charset=utf-8" }),
    filename.replace(/[\\/:*?"<>|]/gu, "_").slice(0, 180),
  );
}

export function SharedStoreManagerView({
  source = chromeSharedStoreManagerSource,
}: {
  source?: SharedStoreManagerSource;
}) {
  const { locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const L = (zh: string, en: string) => (isZh ? zh : en);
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
        setError(
          cause instanceof Error
            ? cause.message
            : isZh
              ? "无法读取共享资料"
              : "Failed to load shared store",
        );
        setPage(undefined);
      })
      .finally(() => {
        if (active && latestRevision.current === requestRevision) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [kind, offset, query, refreshRevision, source, isZh]);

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
            error: L(
              "条目已更新，请刷新后重新预览",
              "Item updated; refresh before previewing again",
            ),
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
              error: cause instanceof Error ? cause.message : L("读取失败", "Read failed"),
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
        throw new Error(
          L(
            "下载期间条目发生变化，请刷新后重试",
            "Item changed during download; refresh and retry",
          ),
        );
      revision = result.revision;
      content += result.content;
      if (result.nextOffset === null) break;
      offset = result.nextOffset;
    }
    if (revision !== item.revision)
      throw new Error(L("条目已更新，请刷新后重试", "Item updated; refresh and retry"));
    const extension = item.kind === "data" ? ".json" : ".txt";
    const name = itemName(item);
    saveDownload(name.endsWith(extension) ? name : `${name}${extension}`, content);
    setStatus(L(`已下载 ${item.namespace} / ${name}`, `Downloaded ${item.namespace} / ${name}`));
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
      setStatus(
        L(
          `已删除 ${pendingDelete.namespace} / ${itemName(pendingDelete)}`,
          `Deleted ${pendingDelete.namespace} / ${itemName(pendingDelete)}`,
        ),
      );
      setRefreshRevision((revision) => revision + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : L("删除失败", "Delete failed"));
    } finally {
      setDeleting(false);
    }
  };

  const nextOffset = page?.nextOffset ?? null;
  const items = page?.items ?? [];
  const categoryTabs = (
    <div className="wa-shared-store-tabs" role="tablist" aria-label={L("资料类型", "Item type")}>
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
        {L("结构化数据", "Structured data")}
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
        {L("备忘录", "Memos")}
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
          type="search"
          aria-label={
            kind === "data"
              ? L("搜索共享数据", "Search shared data")
              : L("搜索备忘录", "Search memos")
          }
          placeholder={
            kind === "data"
              ? L("搜索键名或说明", "Search key or description")
              : L("搜索标题、说明或正文", "Search title, description, or body")
          }
          value={queryDraft}
          onChange={(event) => setQueryDraft(event.currentTarget.value)}
        />
      </label>
      <button type="submit" className="wa-shared-store-command">
        {L("搜索", "Search")}
      </button>
      {query ? (
        <button
          type="button"
          className="wa-shared-store-command"
          onClick={() => {
            setQueryDraft("");
            setQuery("");
            setOffset(0);
          }}
        >
          {L("清除", "Clear")}
        </button>
      ) : null}
    </form>
  );

  return (
    <SettingsSection
      className="wa-shared-store-manager"
      title={L("共享资料", "Shared Store")}
      aria-label={L("共享资料管理", "Manage Shared Store")}
      data-shared-store-manager=""
      heading={
        <header className="wa-shared-store-heading">
          <div>
            <h3>{L("共享资料", "Shared Store")}</h3>
            <p>
              {info
                ? isZh
                  ? `${info.dataCount} 项数据 · ${info.memoCount} 篇备忘录 · ${(info.bytes / 1024).toFixed(1)} / ${(info.maxBytes / 1024).toFixed(0)} KiB`
                  : `${info.dataCount} data · ${info.memoCount} memos · ${(info.bytes / 1024).toFixed(1)} / ${(info.maxBytes / 1024).toFixed(0)} KiB`
                : L("读取中", "Loading")}
            </p>
          </div>
          <button
            type="button"
            className="wa-icon-button"
            data-tip={L("刷新", "Refresh")}
            aria-label={L("刷新共享资料", "Refresh Shared Store")}
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" />
          </button>
        </header>
      }
    >
      {categoryTabs}
      {searchToolbar}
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
        <div className="wa-shared-store-empty wa-loading-state" role="status">
          <Spinner size={14} />
          <span>{L("正在读取…", "Loading…")}</span>
        </div>
      ) : !items.length ? (
        <p className="wa-shared-store-empty">
          {query ? L("没有匹配项", "No matching items") : L("没有共享资料", "No shared items yet")}
        </p>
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
                    {formatDate(item.updatedAt, isZh)}
                  </small>
                  {item.kind === "memo" && item.snippet ? <small>{item.snippet}</small> : null}
                </div>
                <div className="wa-shared-store-actions">
                  <button
                    type="button"
                    className="wa-icon-button"
                    data-tip={L("预览", "Preview")}
                    aria-label={L(`预览 ${name}`, `Preview ${name}`)}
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
                    data-tip={L("下载完整内容", "Download full content")}
                    aria-label={L(`下载 ${name}`, `Download ${name}`)}
                    onClick={() => {
                      void download(item).catch((cause: unknown) =>
                        setError(
                          cause instanceof Error ? cause.message : L("下载失败", "Download failed"),
                        ),
                      );
                    }}
                  >
                    <Download aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wa-icon-button is-danger"
                    data-tip={L("删除", "Delete")}
                    aria-label={L(`删除 ${name}`, `Delete ${name}`)}
                    onClick={() => setPendingDelete(item)}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
                {preview?.id === id ? (
                  <div className="wa-shared-store-preview">
                    <pre>
                      {preview.content || (preview.loading ? L("正在读取…", "Loading…") : "")}
                    </pre>
                    <div>
                      <span role={preview.error ? "alert" : "status"}>
                        {preview.error ||
                          (isZh
                            ? `${preview.content.length} / ${preview.totalChars} 字符`
                            : `${preview.content.length} / ${preview.totalChars} chars`)}
                      </span>
                      {preview.nextOffset !== null && !preview.error ? (
                        <button
                          type="button"
                          className="wa-shared-store-command"
                          disabled={preview.loading}
                          onClick={() => void readPage(item, preview.nextOffset ?? 0, preview)}
                        >
                          {preview.loading ? L("读取中…", "Loading…") : L("加载更多", "Load more")}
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
        <nav
          className="wa-shared-store-pagination"
          aria-label={L("共享资料分页", "Shared store pagination")}
        >
          <button
            type="button"
            className="wa-icon-button"
            data-tip={L("上一页", "Previous page")}
            aria-label={L("上一页", "Previous page")}
            disabled={offset === 0 || loading}
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
          >
            <ChevronLeft aria-hidden="true" />
          </button>
          <span>{`${offset + 1}-${Math.min(offset + PAGE_SIZE, page?.total ?? 0)} / ${page?.total ?? 0}`}</span>
          <button
            type="button"
            className="wa-icon-button"
            data-tip={L("下一页", "Next page")}
            aria-label={L("下一页", "Next page")}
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
          aria-label={L("确认删除共享资料", "Confirm deleting shared item")}
        >
          <p>
            {isZh
              ? `删除「${pendingDelete.namespace} / ${itemName(pendingDelete)}」后，所有站点将无法再读取。`
              : `Deleting "${pendingDelete.namespace} / ${itemName(pendingDelete)}" removes it for all sites.`}
          </p>
          <div>
            <button
              type="button"
              className="wa-shared-store-command"
              disabled={deleting}
              onClick={() => setPendingDelete(null)}
            >
              {L("取消", "Cancel")}
            </button>
            <button
              type="button"
              className="wa-shared-store-command is-danger"
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              {deleting ? L("删除中…", "Deleting…") : L("确认删除", "Confirm delete")}
            </button>
          </div>
        </div>
      ) : null}
    </SettingsSection>
  );
}
