export interface OffscreenClipboardMessage {
  type: "web-assist.offscreen.clipboard.write";
  requestId: string;
  text: string;
}

export interface OffscreenDownloadPrepareMessage {
  type: "web-assist.offscreen.download.prepare";
  requestId: string;
  downloadId: string;
}

export interface OffscreenDownloadRevokeMessage {
  type: "web-assist.offscreen.download.revoke";
  requestId: string;
  downloadId: string;
}

export function isOffscreenClipboardMessage(value: unknown): value is OffscreenClipboardMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "web-assist.offscreen.clipboard.write" &&
    "requestId" in value &&
    typeof value.requestId === "string" &&
    value.requestId.length > 0 &&
    "text" in value &&
    typeof value.text === "string" &&
    value.text.length > 0
  );
}

export function isOffscreenDownloadPrepareMessage(
  value: unknown,
): value is OffscreenDownloadPrepareMessage {
  return (
    isRecord(value) &&
    value.type === "web-assist.offscreen.download.prepare" &&
    isRequestId(value.requestId) &&
    isRequestId(value.downloadId)
  );
}

export function isOffscreenDownloadRevokeMessage(
  value: unknown,
): value is OffscreenDownloadRevokeMessage {
  return (
    isRecord(value) &&
    value.type === "web-assist.offscreen.download.revoke" &&
    isRequestId(value.requestId) &&
    isRequestId(value.downloadId)
  );
}

export function isOffscreenMessage(value: unknown): boolean {
  return (
    isOffscreenClipboardMessage(value) ||
    isOffscreenDownloadPrepareMessage(value) ||
    isOffscreenDownloadRevokeMessage(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRequestId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
