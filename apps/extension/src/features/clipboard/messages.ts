export interface OffscreenClipboardMessage {
  type: "web-assist.offscreen.clipboard.write";
  requestId: string;
  text: string;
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
