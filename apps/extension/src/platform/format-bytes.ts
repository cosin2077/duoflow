export interface FormatBytesOptions {
  /** Use IEC binary unit suffixes (`KiB` / `MiB`) instead of `KB` / `MB`. */
  iec?: boolean;
}

/**
 * Format a byte count using base-1024 units.
 *
 * Defaults to `B` / `KB` / `MB` to match DuoFlow's storage and backup copy; pass `{ iec: true }`
 * where IEC labels (`KiB` / `MiB`) are expected.
 */
export function formatBytes(bytes: number, options?: FormatBytesOptions): string {
  const kb = options?.iec ? "KiB" : "KB";
  const mb = options?.iec ? "MiB" : "MB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ${kb}`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} ${mb}`;
}
