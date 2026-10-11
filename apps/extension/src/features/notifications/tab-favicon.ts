import type { BackgroundMessageSender } from "../../platform/messaging/background-handler";
import { createChromeRpcClient } from "../../platform/messaging/client";

const maxBytes = 1024 * 1024;
function isImageDataUrl(value: string): boolean {
  return (
    /^data:image\/(?:png|jpeg|gif|webp|bmp|x-icon|vnd.microsoft.icon|svg\+xml)[;,]/iu.test(value) &&
    value.length <= maxBytes * 2
  );
}
export async function readTabFavicon(url: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (isImageDataUrl(url)) return url;
  const result = await createChromeRpcClient().call<string>("extension.favicon.read", { url });
  signal.throwIfAborted();
  if (!isImageDataUrl(result)) throw new Error("Invalid favicon data");
  return result;
}

// Runs in the sender's own isolated document, never against a caller-selected tab.
export function documentFaviconUrls(): string[] {
  const links = [
    ...document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"], link[rel="shortcut icon"]'),
  ];
  return [
    ...links.map((link) => {
      const href = link.dataset.webAssistStatus
        ? link.dataset.webAssistOriginalFaviconHref
        : link.getAttribute("href");
      try {
        return new URL(href || "/favicon.ico", document.baseURI).href;
      } catch {
        return "";
      }
    }),
    new URL("/favicon.ico", location.href).href,
  ];
}

export async function loadDocumentFavicon(
  url: string,
  sender: BackgroundMessageSender,
  inspect: (tabId: number, documentId: string) => Promise<string[]>,
  fetchImage: typeof fetch = fetch,
): Promise<string> {
  if (sender.tab?.id === undefined || !sender.documentId || sender.frameId !== 0)
    throw new Error("Missing favicon document");
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error("Invalid favicon URL");
  const candidates = await inspect(sender.tab.id, sender.documentId);
  if (!candidates.includes(url)) throw new Error("Favicon is not part of the sender document");
  const response = await fetchImage(url, {
    credentials: "omit",
    redirect: "follow",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new Error("Favicon unavailable or too large");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty favicon");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) throw new Error("Favicon too large");
      parts.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (!size) throw new Error("Empty favicon");
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  const declared = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const mime =
    declared &&
    /^image\/(?:png|jpeg|gif|webp|bmp|x-icon|vnd.microsoft.icon|svg\+xml)$/u.test(declared)
      ? declared
      : sniffMime(bytes, parsed.pathname);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(binary)}`;
}
function sniffMime(bytes: Uint8Array, pathname: string): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return "image/x-icon";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45)
    return "image/webp";
  if (
    /\.svg$/iu.test(pathname) &&
    /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/iu.test(new TextDecoder().decode(bytes.subarray(0, 1024)))
  )
    return "image/svg+xml";
  throw new Error("Unsupported favicon image");
}
