/** A static unique-origin preview; recorded strings never become executable markup. */
export function requestPreviewHtml(value: unknown): string {
  const formatted = JSON.stringify(value, null, 2);
  const preview =
    formatted.length > 16000
      ? `${formatted.slice(0, 16000)}\n…预览仅显示前16000字符，完整内容请下载JSON。`
      : formatted;
  const text = preview.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'"><meta charset="utf-8"><style>:root{color-scheme:light dark}html,body{margin:0;padding:0;background:#ffffff;color:#1f2328}body{font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;padding:12px 14px;white-space:pre-wrap;overflow-wrap:anywhere}pre{margin:0}@media (prefers-color-scheme: dark){html,body{background:#16181d;color:#e6edf3}}</style><pre>${text}</pre>`;
}
