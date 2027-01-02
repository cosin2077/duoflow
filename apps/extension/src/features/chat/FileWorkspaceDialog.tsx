import type { RunId } from "@duoflow/contracts";
import { Check, Copy, Download, Eye, FolderOpen, RefreshCw, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Spinner } from "../../platform/ui/Spinner";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import {
  chromeFileWorkspaceSource,
  type FileInfo,
  type FilePage,
  type FileWorkspaceSource,
  type WorkspaceFile,
} from "./file-workspace-source";

function revisionLabel(revision: string): string {
  const short = revision.replace(/^revision[_-]/u, "").slice(0, 8);
  return short ? `revision ${short}` : revision.slice(0, 8);
}

function sizeLabel(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_024 * 1_024) return `${(bytes / 1_024).toFixed(1)} KiB`;
  return `${(bytes / (1_024 * 1_024)).toFixed(1)} MiB`;
}

function textFile(file: WorkspaceFile): boolean {
  return (
    file.encoding === "utf-8" ||
    /^text\//u.test(file.contentType) ||
    /\.(md|txt|json|jsonl|ndjson|js|ts|tsx|jsx|css|html|xml|yaml|yml|csv|tsv|sql|py|sh)$/iu.test(
      file.path,
    )
  );
}

/**
 * 工具落盘时把调用 ID 拼在文件名前（`outputs/tool_<uuid>-audit-note.md`），
 * 那是内部去重前缀，对用户没有意义。列表与预览标题只显示真实文件名，
 * 完整原始路径仍保留在 `title` 与次要元信息里。
 */
const INTERNAL_CALL_PREFIX =
  /^(?:tool|call)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/iu;

export function fileNameForDisplay(path: string): string {
  const segments = path.split("/");
  const name = segments.pop() ?? path;
  const stripped = name.replace(INTERNAL_CALL_PREFIX, "");
  return stripped || name || path;
}

function ConfirmDialog({
  message,
  onCancel,
  onConfirm,
}: {
  message: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useManagedDialog<HTMLDivElement>(onCancel, "[data-confirm-cancel]");
  return (
    <div className="wa-file-workspace-confirm-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="wa-file-workspace-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-label="确认操作"
        aria-describedby="wa-file-workspace-confirm-message"
      >
        <p id="wa-file-workspace-confirm-message">{message}</p>
        <div className="wa-file-workspace-confirm-actions">
          <button type="button" data-confirm-cancel onClick={onCancel}>
            取消
          </button>
          <button type="button" className="is-danger" onClick={onConfirm}>
            确认
          </button>
        </div>
      </div>
    </div>
  );
}

export function formatPreviewContent(file: WorkspaceFile, content: string): string {
  const isJson = /json/iu.test(file.contentType) || /\.json$/iu.test(file.path);
  if (!isJson || content.length > 200_000) return content;
  try {
    return JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    return content;
  }
}

function PreviewDialog({
  preview,
  onDownload,
  onClose,
}: {
  preview: { file: WorkspaceFile; content: string; truncated?: boolean };
  onDownload: () => void;
  onClose: () => void;
}) {
  const ref = useManagedDialog<HTMLDivElement>(onClose, '[aria-label="关闭预览"]');
  const [copied, setCopied] = useState(false);
  const displayName = fileNameForDisplay(preview.file.path);
  const formattedContent = useMemo(
    () => formatPreviewContent(preview.file, preview.content),
    [preview.file, preview.content],
  );
  const handleCopy = () => {
    void navigator.clipboard
      ?.writeText(formattedContent)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1_500);
      })
      .catch(() => undefined);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: useManagedDialog owns Escape dismissal; backdrop only handles pointer click-to-dismiss.
    <div
      className="wa-file-workspace-preview-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className="wa-file-workspace-preview"
        role="dialog"
        aria-modal="true"
        aria-label={`预览 ${displayName}`}
      >
        <header>
          <div className="wa-file-workspace-preview-title">
            <strong title={preview.file.path}>{displayName}</strong>
            <small>
              {sizeLabel(preview.file.bytes)}
              {preview.file.contentType ? ` · ${preview.file.contentType}` : ""}
            </small>
          </div>
          <div className="wa-file-workspace-actions">
            <button
              type="button"
              onClick={handleCopy}
              aria-label={`复制 ${displayName} 内容`}
              title={copied ? "已复制" : "复制"}
            >
              {copied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={onDownload}
              aria-label={`下载 ${displayName}`}
              title="下载"
            >
              <Download size={14} aria-hidden="true" />
            </button>
            <button type="button" onClick={onClose} aria-label="关闭预览" title="关闭">
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </header>
        {preview.truncated ? (
          <p className="wa-file-workspace-preview-note">
            仅预览前 32,000 字符（共 {sizeLabel(preview.file.bytes)}），完整内容请下载查看。
          </p>
        ) : null}
        <pre>{formattedContent}</pre>
      </div>
    </div>
  );
}

export function FileWorkspaceDialog({
  runId,
  source = chromeFileWorkspaceSource,
  onClose,
}: {
  runId: RunId;
  source?: FileWorkspaceSource;
  onClose: () => void;
}) {
  const [page, setPage] = useState<FilePage>();
  const [info, setInfo] = useState<FileInfo>();
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [preview, setPreview] = useState<{
    file: WorkspaceFile;
    content: string;
    truncated?: boolean;
  }>();
  const [busyRef, setBusyRef] = useState<string>();
  const [clearing, setClearing] = useState(false);
  const [confirmation, setConfirmation] = useState<
    { message: string; action: () => Promise<void> } | undefined
  >();

  const dialogRef = useManagedDialog<HTMLElement>(onClose, '[aria-label="关闭文件工作区"]');

  const load = useCallback(
    async (nextCursor?: string) => {
      setLoading(true);
      setError(undefined);
      try {
        const [nextPage, nextInfo] = await Promise.all([
          source.list({ runId, ...(nextCursor ? { cursor: nextCursor } : {}) }),
          source.info(runId),
        ]);
        setPage(nextPage);
        setInfo(nextInfo);
        setCursor(nextCursor);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "读取文件工作区失败");
      } finally {
        setLoading(false);
      }
    },
    [runId, source],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const download = async (file: WorkspaceFile) => {
    setBusyRef(file.fileRef);
    try {
      const result = await source.download(runId, file.fileRef);
      // The background route normally delegates to chrome.downloads so large
      // files never cross the runtime message size limit. The data fallback is
      // retained for test hosts and older service workers.
      if (result.downloadId === undefined) {
        if (result.data === undefined) throw new Error("下载结果缺少文件内容");
        const binary = atob(result.data);
        const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
        const blob = new Blob([bytes], { type: file.contentType || "application/octet-stream" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = file.path.split("/").pop() || "download";
        anchor.click();
        URL.revokeObjectURL(url);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "下载文件失败");
    } finally {
      setBusyRef(undefined);
    }
  };

  const remove = async (file: WorkspaceFile) => {
    setBusyRef(file.fileRef);
    try {
      await source.remove(runId, file.fileRef, file.revision);
      await load(cursor);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除文件失败");
    } finally {
      setBusyRef(undefined);
    }
  };

  const clear = async () => {
    setClearing(true);
    try {
      await source.clear(runId);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "清空文件工作区失败");
    } finally {
      setClearing(false);
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: useManagedDialog owns Escape dismissal; backdrop only handles pointer click-to-dismiss.
    <div
      className="wa-file-workspace-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !preview && !confirmation) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="wa-file-workspace-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="文件工作区"
      >
        <header className="wa-file-workspace-header">
          <div className="wa-file-workspace-title">
            <FolderOpen aria-hidden="true" size={16} />
            <div className="wa-file-workspace-title-copy">
              <strong>文件工作区</strong>
              {info ? (
                <span
                  title={
                    info.usage.activeBytes !== undefined &&
                    info.usage.workspaceBytes > info.usage.activeBytes
                      ? `工作区总占用 ${sizeLabel(info.usage.workspaceBytes)}（含历史版本与内部缓存）`
                      : undefined
                  }
                >
                  {`本页 ${page?.entries.length ?? 0} 个文件 · ${sizeLabel(info.usage.activeBytes ?? info.usage.workspaceBytes)}`}
                </span>
              ) : null}
            </div>
          </div>
          <div className="wa-file-workspace-actions">
            <button
              type="button"
              onClick={() => void load(cursor)}
              disabled={loading || clearing}
              aria-label="刷新文件列表"
              title="刷新"
            >
              <RefreshCw size={14} aria-hidden="true" />
            </button>
            {page?.entries.length ? (
              <button
                type="button"
                className="is-danger"
                onClick={() =>
                  setConfirmation({
                    message: "确认清空此会话的全部文件和历史版本？此操作不可恢复。",
                    action: clear,
                  })
                }
                disabled={loading || clearing}
                aria-label="清空文件工作区"
                title="清空"
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            ) : null}
            <button type="button" onClick={onClose} aria-label="关闭文件工作区" data-tip="关闭">
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </header>
        {error ? (
          <p className="wa-file-workspace-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="wa-file-workspace-body">
          {loading ? (
            <div className="wa-file-workspace-empty wa-loading-state" role="status">
              <Spinner size={14} />
              <span>正在读取文件列表…</span>
            </div>
          ) : null}
          {!loading && !page?.entries.length ? (
            <div className="wa-file-workspace-empty">
              <FolderOpen size={24} aria-hidden="true" />
              <strong>当前工作区还没有文件</strong>
              <span>Agent 在本会话中保存、导出或生成的本地文件会显示在这里。</span>
            </div>
          ) : null}
          {!loading &&
            page?.entries.map((file) => (
              <div className="wa-file-workspace-row" key={file.fileRef}>
                <div className="wa-file-workspace-meta">
                  <strong title={file.path}>{fileNameForDisplay(file.path)}</strong>
                  <small title={file.path}>
                    {sizeLabel(file.bytes)} · {file.contentType || "文件"} ·{" "}
                    {revisionLabel(file.revision)}
                  </small>
                </div>
                <div className="wa-file-workspace-row-actions">
                  {textFile(file) ? (
                    <button
                      type="button"
                      disabled={busyRef === file.fileRef}
                      onClick={() =>
                        void source
                          .read(runId, file.fileRef)
                          .then((result) => {
                            if (result.content !== null)
                              setPreview({
                                file,
                                content: result.content,
                                truncated: result.complete === false,
                              });
                          })
                          .catch((cause) =>
                            setError(cause instanceof Error ? cause.message : "预览文件失败"),
                          )
                      }
                      aria-label={`预览 ${fileNameForDisplay(file.path)}`}
                      title="预览"
                    >
                      <Eye size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={busyRef === file.fileRef}
                    onClick={() => void download(file)}
                    aria-label={`下载 ${fileNameForDisplay(file.path)}`}
                    title="下载"
                  >
                    <Download size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="is-danger"
                    disabled={busyRef === file.fileRef}
                    onClick={() =>
                      setConfirmation({
                        message: `确认删除 ${fileNameForDisplay(file.path)}？此操作会删除当前版本。`,
                        action: async () => remove(file),
                      })
                    }
                    aria-label={`删除 ${fileNameForDisplay(file.path)}`}
                    title="删除"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
        </div>
        {cursor || page?.nextCursor ? (
          <footer className="wa-file-workspace-footer">
            <button type="button" disabled={!cursor || loading} onClick={() => void load()}>
              回到第一页
            </button>
            <button
              type="button"
              disabled={!page?.nextCursor || loading}
              onClick={() => void load(page?.nextCursor ?? undefined)}
            >
              下一页
            </button>
          </footer>
        ) : null}
      </section>
      {preview ? (
        <PreviewDialog
          preview={preview}
          onDownload={() => void download(preview.file)}
          onClose={() => setPreview(undefined)}
        />
      ) : null}
      {confirmation ? (
        <ConfirmDialog
          message={confirmation.message}
          onCancel={() => setConfirmation(undefined)}
          onConfirm={() => {
            const action = confirmation.action;
            setConfirmation(undefined);
            void action();
          }}
        />
      ) : null}
    </div>
  );
}
