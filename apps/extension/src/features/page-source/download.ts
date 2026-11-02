/**
 * Start a browser download for a Blob and release the object URL afterwards.
 *
 * The revoke must not run in the same task as click(): the browser reads the blob asynchronously,
 * and an immediate revokeObjectURL cancels the download for large payloads. Both the capture and
 * page-source download paths go through here so the two cannot drift apart again.
 */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
