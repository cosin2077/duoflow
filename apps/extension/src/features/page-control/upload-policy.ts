export const MAX_UPLOAD_FILES = 10;
export const MAX_UPLOAD_FILE_BYTES = 30 * 1024 * 1024;
export const MAX_UPLOAD_TOTAL_BYTES = 64 * 1024 * 1024;

export function base64ByteLength(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((value.length * 3) / 4) - padding);
}

export function uploadFileSizeViolation(
  files: readonly { name: string; bytes: number }[],
): string | null {
  let totalBytes = 0;
  for (const file of files) {
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 0) {
      return `文件 ${file.name} 的大小无效`;
    }
    if (file.bytes > MAX_UPLOAD_FILE_BYTES) {
      return `文件 ${file.name} 超过 30 MiB 上限`;
    }
    totalBytes += file.bytes;
    if (totalBytes > MAX_UPLOAD_TOTAL_BYTES) {
      return "上传文件总量超过 64 MiB 上限";
    }
  }
  return null;
}
