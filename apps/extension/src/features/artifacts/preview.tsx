import { Download, ExternalLink, Play, ShieldCheck, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { deepActiveElement, useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import type { ResolvedArtifact } from "./service";

export interface HtmlPreviewDocument {
  nonce: string;
  mode: HtmlPreviewMode;
  sandbox: "allow-scripts";
  srcDoc: string;
}

export type HtmlPreviewMode = "safe" | "run";
export const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;

export function isTextArtifact(artifact: Pick<ResolvedArtifact, "mimeType" | "name">): boolean {
  return (
    /^(?:text\/[^;\s]+|application\/(?:json|[\w.+-]+\+json|javascript|xml|[\w.+-]+\+xml|x-(?:yaml|sh|python|typescript)))(?:\s*;|$)/i.test(
      artifact.mimeType,
    ) ||
    /\.(?:txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|toml|ini|log|js|jsx|ts|tsx|css|scss|html|xml|py|rs|go|java|c|h|cpp|sh|sql)$/i.test(
      artifact.name ?? "",
    )
  );
}

export async function downloadArtifactFile(artifact: ResolvedArtifact): Promise<void> {
  // The offscreen persistent-download owner retains its URL until Chrome reports
  // complete/interrupted, even if this preview or its host page closes meanwhile.
  await createChromeRpcClient().call("artifact.download", { id: artifact.id });
}

function randomNonce(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

export function createHtmlPreviewDocument(
  html: string,
  nonceFactory: () => string = randomNonce,
  mode: HtmlPreviewMode = "safe",
): HtmlPreviewDocument {
  const nonce = nonceFactory();
  const csp = [
    "default-src 'none'",
    "base-uri 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "img-src data: blob:",
    "style-src 'unsafe-inline'",
    mode === "run" ? "script-src 'unsafe-inline'" : `script-src 'nonce-${nonce}'`,
  ].join("; ");
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const charset = parsed.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const policy = parsed.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", csp);
  parsed.head.prepend(policy);
  parsed.head.prepend(charset);
  // 这里曾注入一个 parent.postMessage({type:"preview-ready"}) 的脚本，但全仓没有监听方。
  // 它既不构成握手鉴权，又让人误以为存在一条已鉴权的通道，因此删除；nonce 仍只用于 CSP。
  return {
    nonce,
    mode,
    sandbox: "allow-scripts",
    srcDoc: `<!doctype html>${parsed.documentElement.outerHTML}`,
  };
}

export function ArtifactPreview({
  html,
  title,
  nonce,
  mode = "safe",
}: {
  html: string;
  title: string;
  nonce?: () => string;
  mode?: HtmlPreviewMode;
}) {
  const preview = useMemo(() => createHtmlPreviewDocument(html, nonce, mode), [html, mode, nonce]);
  return (
    <iframe
      className="wa-artifact-preview"
      title={title}
      sandbox={preview.sandbox}
      srcDoc={preview.srcDoc}
      referrerPolicy="no-referrer"
    />
  );
}

export function ArtifactPreviewDialog({
  artifact,
  onClose,
  onDownload,
}: {
  artifact: ResolvedArtifact;
  onClose(): void;
  onDownload(): void | Promise<void>;
}) {
  const [text, setText] = useState("");
  const [objectUrl, setObjectUrl] = useState<string>();
  const [htmlMode, setHtmlMode] = useState<HtmlPreviewMode>("safe");
  const [error, setError] = useState<string>();
  const uiRoot = useUiRoot();
  const trigger = useRef(deepActiveElement(document));
  const pdf = artifact.mimeType === "application/pdf" || /\.pdf$/i.test(artifact.name ?? "");
  const textPreview = isTextArtifact(artifact);
  const textTooLarge =
    textPreview && Math.max(artifact.size, artifact.blob.size) > MAX_TEXT_PREVIEW_BYTES;
  const dialogRef = useManagedDialog<HTMLElement>(onClose, '[aria-label="关闭产物预览"]');
  // 父组件每次重建 artifact 对象时，blob/mimeType 内容不变但对象身份会变，
  // 直接进依赖数组会重读 blob。用 ref 取最新值，effect 只按产物 id 触发。
  const latest = useRef(artifact);
  latest.current = artifact;
  const artifactId = artifact.id;
  useEffect(() => {
    let active = true;
    const { blob, mimeType } = latest.current;
    // 异步读完后产物可能已经换了一个；只在仍指向同一个产物时落盘。
    const isCurrent = () => active && latest.current.id === artifactId;
    setHtmlMode("safe");
    setText("");
    setObjectUrl(undefined);
    setError(undefined);
    if (isTextArtifact(latest.current) && !textTooLarge) {
      void blob
        .text()
        .then((value) => {
          if (isCurrent()) setText(value);
        })
        .catch(() => {
          if (isCurrent()) setError("无法读取文件，请下载后查看。");
        });
    }
    if (mimeType.startsWith("image/") || (pdf && location.protocol === "chrome-extension:")) {
      const url = URL.createObjectURL(pdf ? new Blob([blob], { type: "application/pdf" }) : blob);
      setObjectUrl(url);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        URL.revokeObjectURL(url);
      };
      window.addEventListener("pagehide", release);
      return () => {
        active = false;
        window.removeEventListener("pagehide", release);
        release();
      };
    }
    return () => {
      active = false;
    };
  }, [artifactId, pdf, textTooLarge]);
  const isZh =
    typeof document === "undefined" ||
    !document.documentElement.lang ||
    document.documentElement.lang.toLowerCase().startsWith("zh");
  const name = artifact.name ?? (isZh ? "未命名产物" : "Untitled artifact");
  return createPortal(
    <section
      ref={dialogRef}
      className="wa-artifact-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? `预览 ${name}` : `Preview ${name}`}
    >
      <header>
        <strong>{name}</strong>
        <div>
          {artifact.mimeType === "text/html" && !textTooLarge ? (
            <>
              <button
                type="button"
                className={htmlMode === "safe" ? "is-active" : undefined}
                aria-label={isZh ? "安全 HTML 预览" : "Safe HTML preview"}
                aria-pressed={htmlMode === "safe"}
                data-tip={isZh ? "安全预览" : "Safe preview"}
                onClick={() => setHtmlMode("safe")}
              >
                <ShieldCheck aria-hidden="true" size={15} />
              </button>
              <button
                type="button"
                className={htmlMode === "run" ? "is-active is-risk" : "is-risk"}
                aria-label={isZh ? "运行 HTML 预览" : "Run HTML preview"}
                aria-pressed={htmlMode === "run"}
                data-tip={isZh ? "在隔离沙箱中运行" : "Run in isolated sandbox"}
                onClick={() => setHtmlMode("run")}
              >
                <Play aria-hidden="true" size={15} />
              </button>
            </>
          ) : null}
          <button
            type="button"
            aria-label={`下载 ${name}`}
            onClick={() => {
              void Promise.resolve()
                .then(onDownload)
                .catch(() => setError("无法下载文件，请重试。"));
            }}
          >
            <Download aria-hidden="true" size={15} />
          </button>
          <button type="button" aria-label="关闭产物预览" onClick={onClose}>
            <X aria-hidden="true" size={15} />
          </button>
        </div>
      </header>
      {error ? <p role="alert">{error}</p> : null}
      {textTooLarge ? (
        <div className="wa-artifact-file-info">
          <p>
            {artifact.mimeType} ·{" "}
            {(Math.max(artifact.size, artifact.blob.size) / 1024 / 1024).toFixed(1)} MB
          </p>
          <p>文件超过 2 MB 预览上限，请下载后查看。</p>
        </div>
      ) : pdf ? (
        objectUrl ? (
          <iframe title={`${name} PDF 预览`} src={objectUrl} />
        ) : (
          <div className="wa-artifact-file-info">
            <p>PDF · {(artifact.size / 1024).toFixed(1)} KB</p>
            <button
              type="button"
              onClick={() => {
                // Background opens an extension-owned page: host frame-src/object-src policies
                // cannot block the PDF viewer, and no file bytes are exposed to the host page.
                void createChromeRpcClient()
                  .call("extension.url.open", {
                    url: chrome.runtime.getURL(
                      `/attachment-preview.html#${encodeURIComponent(artifact.id)}`,
                    ),
                  })
                  .catch(() => setError("无法打开 PDF 预览，请下载后查看。"));
              }}
            >
              <ExternalLink aria-hidden="true" size={16} />
              在新标签页中预览 PDF
            </button>
          </div>
        )
      ) : artifact.mimeType === "text/html" ? (
        <ArtifactPreview
          html={text}
          mode={htmlMode}
          title={`${name} ${htmlMode === "run" ? "运行" : "安全"}预览`}
        />
      ) : artifact.mimeType.startsWith("image/") && objectUrl ? (
        <img src={objectUrl} alt={name} />
      ) : textPreview ? (
        <pre>{text}</pre>
      ) : (
        <div className="wa-artifact-file-info">
          <p>
            {artifact.mimeType || "未知文件类型"} · {(artifact.size / 1024).toFixed(1)} KB
          </p>
          <p>此文件类型不支持安全预览，请使用上方下载按钮查看。</p>
        </div>
      )}
    </section>,
    uiRoot.getOverlayContainer(trigger.current),
  );
}
