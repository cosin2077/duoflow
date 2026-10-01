import {
  isOffscreenClipboardMessage,
  isOffscreenDownloadPrepareMessage,
  isOffscreenDownloadRevokeMessage,
} from "./messages";

interface TextClipboard {
  writeText(text: string): Promise<void>;
}

interface DownloadDatabase {
  pendingDownloads: {
    get(
      id: string,
    ): Promise<{ blob: Blob; filename: string; objectUrl?: string | undefined } | undefined>;
    update(id: string, changes: { objectUrl?: string }): Promise<number>;
  };
}

export async function handleOffscreenClipboardMessage(
  message: unknown,
  clipboard: TextClipboard,
): Promise<{ ok: true } | { ok: false; error: string } | undefined> {
  if (!isOffscreenClipboardMessage(message)) return undefined;
  try {
    await clipboard.writeText(message.text);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Clipboard write failed",
    };
  }
}

export function createOffscreenDownloadHandler(
  database: DownloadDatabase,
  urlApi: Pick<typeof URL, "createObjectURL" | "revokeObjectURL">,
) {
  const urls = new Map<string, string>();
  return async function handleOffscreenDownloadMessage(
    message: unknown,
  ): Promise<{ ok: true; url?: string } | { ok: false; error: string } | undefined> {
    try {
      if (isOffscreenDownloadPrepareMessage(message)) {
        const record = await database.pendingDownloads.get(message.downloadId);
        if (!record) throw new Error("Pending download was not found");
        const priorUrl = urls.get(message.downloadId);
        if (priorUrl !== undefined) return { ok: true, url: priorUrl };
        const namedFile = new File([record.blob], record.filename, { type: record.blob.type });
        const url = urlApi.createObjectURL(namedFile);
        urls.set(message.downloadId, url);
        await database.pendingDownloads.update(message.downloadId, { objectUrl: url });
        return { ok: true, url };
      }
      if (isOffscreenDownloadRevokeMessage(message)) {
        const record = await database.pendingDownloads.get(message.downloadId);
        const url = urls.get(message.downloadId) ?? record?.objectUrl;
        if (url !== undefined) {
          urlApi.revokeObjectURL(url);
        }
        urls.delete(message.downloadId);
        return { ok: true };
      }
      return undefined;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Offscreen download failed",
      };
    }
  };
}
