import { useMemo } from "react";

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
