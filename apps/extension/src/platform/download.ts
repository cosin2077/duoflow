export interface DownloadBlobOptions {
  /** Delay before releasing the object URL (ms). Default `1_000`. */
  revokeDelayMs?: number;
  /** Temporarily append the anchor to `document.body` before clicking (helpful for large payloads). */
  appendToBody?: boolean;
}

/**
 * Start a browser download for a Blob and release the object URL asynchronously afterwards.
 *
 * The revoke must not run synchronously in the same task as `click()`: the browser reads the blob
 * asynchronously, and an immediate `revokeObjectURL` can cancel downloads for larger payloads.
 */
export function downloadBlob(blob: Blob, name: string, options?: DownloadBlobOptions): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  if (options?.appendToBody && document.body) {
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  } else {
    anchor.click();
  }
  const delay = options?.revokeDelayMs ?? 1_000;
  const schedule = typeof window !== "undefined" ? window.setTimeout : setTimeout;
  schedule(() => URL.revokeObjectURL(url), delay);
}
