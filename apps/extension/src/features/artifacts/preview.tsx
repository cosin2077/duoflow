import { Download, Play, ShieldCheck, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import type { ResolvedArtifact } from "./service";

export interface HtmlPreviewDocument {
  nonce: string;
  mode: HtmlPreviewMode;
  sandbox: "allow-scripts";
  srcDoc: string;
}

export type HtmlPreviewMode = "safe" | "run";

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
  onDownload(): void;
}) {
  const [text, setText] = useState("");
  const [objectUrl, setObjectUrl] = useState<string>();
  const [htmlMode, setHtmlMode] = useState<HtmlPreviewMode>("safe");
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
    if (/^(?:text\/|application\/(?:json|javascript))/i.test(mimeType)) {
      void blob.text().then((value) => {
        if (isCurrent()) setText(value);
      });
    }
    if (mimeType.startsWith("image/")) {
      const url = URL.createObjectURL(blob);
      setObjectUrl(url);
      return () => {
        active = false;
        URL.revokeObjectURL(url);
      };
    }
    return () => {
      active = false;
    };
  }, [artifactId]);
  const name = artifact.name ?? "未命名产物";
  return (
    <section
      ref={dialogRef}
      className="wa-artifact-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${name}`}
    >
      <header>
        <strong>{name}</strong>
        <div>
          {artifact.mimeType === "text/html" ? (
            <>
              <button
                type="button"
                className={htmlMode === "safe" ? "is-active" : undefined}
                aria-label="安全 HTML 预览"
                aria-pressed={htmlMode === "safe"}
                data-tip="安全预览"
                onClick={() => setHtmlMode("safe")}
              >
                <ShieldCheck aria-hidden="true" size={15} />
              </button>
              <button
                type="button"
                className={htmlMode === "run" ? "is-active is-risk" : "is-risk"}
                aria-label="运行 HTML 预览"
                aria-pressed={htmlMode === "run"}
                data-tip="在隔离沙箱中运行"
                onClick={() => setHtmlMode("run")}
              >
                <Play aria-hidden="true" size={15} />
              </button>
            </>
          ) : null}
          <button type="button" aria-label={`下载 ${name}`} onClick={onDownload}>
            <Download aria-hidden="true" size={15} />
          </button>
          <button type="button" aria-label="关闭产物预览" onClick={onClose}>
            <X aria-hidden="true" size={15} />
          </button>
        </div>
      </header>
      {artifact.mimeType === "text/html" ? (
        <ArtifactPreview
          html={text}
          mode={htmlMode}
          title={`${name} ${htmlMode === "run" ? "运行" : "安全"}预览`}
        />
      ) : artifact.mimeType.startsWith("image/") && objectUrl ? (
        <img src={objectUrl} alt={name} />
      ) : /^(?:text\/|application\/(?:json|javascript))/i.test(artifact.mimeType) ? (
        <pre>{text}</pre>
      ) : (
        <p>此文件类型不支持安全预览，请下载后查看。</p>
      )}
    </section>
  );
}
