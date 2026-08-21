import { Download, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ResolvedArtifact } from "./service";

export interface HtmlPreviewDocument {
  nonce: string;
  sandbox: "allow-scripts";
  srcDoc: string;
}

function randomNonce(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

export function createHtmlPreviewDocument(
  html: string,
  nonceFactory: () => string = randomNonce,
): HtmlPreviewDocument {
  const nonce = nonceFactory();
  const csp = [
    "default-src 'none'",
    "base-uri 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "img-src data: blob:",
    "style-src 'unsafe-inline'",
    `script-src 'nonce-${nonce}'`,
  ].join("; ");
  const channelScript = `parent.postMessage({channel:${JSON.stringify(nonce)},type:"preview-ready"},"*")`;
  return {
    nonce,
    sandbox: "allow-scripts",
    srcDoc: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body>${html}<script nonce="${nonce}">${channelScript}</script></body></html>`,
  };
}

export function ArtifactPreview({
  html,
  title,
  nonce,
}: {
  html: string;
  title: string;
  nonce?: () => string;
}) {
  const preview = useMemo(() => createHtmlPreviewDocument(html, nonce), [html, nonce]);
  return (
    <iframe
      className="wa-artifact-preview"
      title={title}
      sandbox={preview.sandbox}
      srcDoc={preview.srcDoc}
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
  useEffect(() => {
    let active = true;
    if (/^(?:text\/|application\/(?:json|javascript))/i.test(artifact.mimeType)) {
      void artifact.blob.text().then((value) => {
        if (active) setText(value);
      });
    }
    if (artifact.mimeType.startsWith("image/")) {
      const url = URL.createObjectURL(artifact.blob);
      setObjectUrl(url);
      return () => {
        active = false;
        URL.revokeObjectURL(url);
      };
    }
    return () => {
      active = false;
    };
  }, [artifact]);
  const name = artifact.name ?? "未命名产物";
  return (
    <section className="wa-artifact-dialog" role="dialog" aria-label={`预览 ${name}`}>
      <header>
        <strong>{name}</strong>
        <div>
          <button type="button" aria-label={`下载 ${name}`} onClick={onDownload}>
            <Download aria-hidden="true" size={15} />
          </button>
          <button type="button" aria-label="关闭产物预览" onClick={onClose}>
            <X aria-hidden="true" size={15} />
          </button>
        </div>
      </header>
      {artifact.mimeType === "text/html" ? (
        <ArtifactPreview html={text} title={`${name} 安全预览`} />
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
