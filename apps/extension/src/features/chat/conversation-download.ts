import { PRODUCT_NAME } from "@web-assist/brand";
import type { CanonicalMessage } from "@web-assist/contracts";

/** Clipboard write that also works where the async Clipboard API is refused (side panel focus). */
export async function copyText(text: string, doc: Document = document): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = doc.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    (doc.body ?? doc.documentElement).append(area);
    area.select();
    try {
      return doc.execCommand("copy");
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
}

type Exportable = Pick<CanonicalMessage, "role" | "content" | "createdAt"> &
  Partial<Pick<CanonicalMessage, "kind" | "noticeLevel">>;

function visible(messages: readonly Exportable[]): Exportable[] {
  return messages.filter(
    (message) =>
      (message.role === "user" || message.role === "assistant") && message.content.trim() !== "",
  );
}

export function conversationMarkdown(title: string, messages: readonly Exportable[]): string {
  const lines = [`# ${title}`, "", `导出时间：${new Date().toLocaleString("zh-CN")}`, ""];
  for (const message of visible(messages)) {
    const who = message.role === "user" ? "我" : PRODUCT_NAME;
    const at = message.createdAt ? ` · ${new Date(message.createdAt).toLocaleString("zh-CN")}` : "";
    lines.push(`## ${who}${at}`, "", message.content.trim(), "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function conversationJson(title: string, messages: readonly Exportable[]): string {
  return `${JSON.stringify(
    {
      title,
      exportedAt: new Date().toISOString(),
      messages: visible(messages).map(({ role, content, createdAt }) => ({
        role,
        content,
        createdAt: createdAt ? new Date(createdAt).toISOString() : undefined,
      })),
    },
    null,
    2,
  )}\n`;
}

export function downloadText(
  filename: string,
  text: string,
  type: string,
  doc: Document = document,
) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const revokeLater = () => setTimeout(() => URL.revokeObjectURL(url), 10_000);
  if (typeof chrome !== "undefined" && chrome.downloads?.download) {
    try {
      chrome.downloads.download({ url, filename, saveAs: false }, () => {
        if (chrome.runtime?.lastError) {
          const anchor = doc.createElement("a");
          anchor.href = url;
          anchor.download = filename;
          anchor.style.display = "none";
          (doc.body ?? doc.documentElement).append(anchor);
          anchor.click();
          anchor.remove();
        }
        revokeLater();
      });
      return;
    } catch {
      // Fall back to anchor download below.
    }
  }
  const anchor = doc.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  (doc.body ?? doc.documentElement).append(anchor);
  anchor.click();
  anchor.remove();
  revokeLater();
}

export function exportFileBase(title: string): string {
  const safe = title
    .replace(/[\\/:*?"<>|\s]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 60);
  return `${safe || "web-assist"}-${new Date().toISOString().slice(0, 10)}`;
}
