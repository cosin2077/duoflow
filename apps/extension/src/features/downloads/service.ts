import type { PendingDownloadRecord } from "../../platform/storage/database";

interface PendingDownloadTable {
  get(id: string): Promise<PendingDownloadRecord | undefined>;
  put(record: PendingDownloadRecord): Promise<unknown>;
  update(id: string, changes: Partial<PendingDownloadRecord>): Promise<number>;
  delete(id: string): Promise<void>;
  toArray(): Promise<PendingDownloadRecord[]>;
  where(index: "downloadId"): {
    equals(value: number): { first(): Promise<PendingDownloadRecord | undefined> };
  };
}

interface DownloadItem {
  id: number;
  state: "in_progress" | "interrupted" | "complete";
}

interface DownloadApi {
  search(query: { id?: number; url?: string }): Promise<DownloadItem[]>;
  download(options: {
    url: string;
    filename: string;
    saveAs: false;
    conflictAction: "uniquify";
  }): Promise<number>;
  onChanged: {
    addListener(listener: (delta: { id: number; state?: { current?: string } }) => void): void;
  };
}

interface OffscreenCoordinator {
  acquirePersistent(id: string): Promise<() => Promise<void>>;
  finishPersistent(id: string): Promise<void>;
  reconcilePersistent(activeIds: ReadonlySet<string>): Promise<void>;
}

interface DownloadServiceDependencies {
  pendingDownloads: PendingDownloadTable;
  downloads: DownloadApi;
  coordinator: OffscreenCoordinator;
  runtime: {
    sendMessage(message: Record<string, unknown>): Promise<unknown>;
  };
  now?: () => number;
  createId?: () => string;
  onRecoveryError?: (id: string, error: unknown) => void;
}

export class PersistentDownloadService {
  private startPromise: Promise<void> | undefined;
  private readonly activeCleanup = new Set<string>();
  private readonly onChanged = (delta: { id: number; state?: { current?: string } }) => {
    if (delta.state?.current !== "complete" && delta.state?.current !== "interrupted") return;
    void this.dependencies.pendingDownloads
      .where("downloadId")
      .equals(delta.id)
      .first()
      .then((record) => (record ? this.finish(record.id) : undefined))
      .catch(() => undefined);
  };
  constructor(private readonly dependencies: DownloadServiceDependencies) {}

  start(): Promise<void> {
    if (this.startPromise) return this.startPromise;
    this.dependencies.downloads.onChanged.addListener(this.onChanged);
    this.startPromise = this.recoverPending();
    return this.startPromise;
  }

  async download(blob: Blob, filename: string): Promise<number> {
    await this.start();
    const id = this.dependencies.createId?.() ?? crypto.randomUUID();
    const record: PendingDownloadRecord = {
      id,
      filename: sanitizeDownloadFilename(filename),
      blob,
      createdAt: (this.dependencies.now ?? Date.now)(),
    };
    await this.dependencies.pendingDownloads.put(record);
    return this.launch(record);
  }

  private async recoverPending(): Promise<void> {
    const records = await this.dependencies.pendingDownloads.toArray();
    await this.dependencies.coordinator.reconcilePersistent(new Set(records.map(({ id }) => id)));
    await Promise.all(
      records.map(async (record) => {
        try {
          await this.launch(record);
        } catch (error) {
          this.dependencies.onRecoveryError?.(record.id, error);
        }
      }),
    );
  }

  private async launch(initial: PendingDownloadRecord): Promise<number> {
    const release = await this.dependencies.coordinator.acquirePersistent(initial.id);
    let acceptedByChrome = false;
    try {
      let record = (await this.dependencies.pendingDownloads.get(initial.id)) ?? initial;
      const existing = await this.findExisting(record);
      if (existing) {
        if (isTerminal(existing)) {
          await this.finish(record.id);
          return existing.id;
        }
        if (record.downloadId !== existing.id) {
          await this.dependencies.pendingDownloads.update(record.id, { downloadId: existing.id });
        }
        return existing.id;
      }

      const response = await this.dependencies.runtime.sendMessage({
        type: "web-assist.offscreen.download.prepare",
        requestId: crypto.randomUUID(),
        downloadId: record.id,
      });
      const url = offscreenUrl(response);
      record = (await this.dependencies.pendingDownloads.get(record.id)) ?? record;
      const raced = await this.findExisting(record, url);
      if (raced) {
        if (isTerminal(raced)) {
          await this.finish(record.id);
          return raced.id;
        }
        await this.dependencies.pendingDownloads.update(record.id, { downloadId: raced.id });
        return raced.id;
      }

      const downloadId = await this.dependencies.downloads.download({
        url,
        filename: record.filename,
        saveAs: false,
        conflictAction: "uniquify",
      });
      acceptedByChrome = true;
      await this.dependencies.pendingDownloads.update(record.id, { downloadId });
      const latest = await this.dependencies.downloads.search({ id: downloadId });
      if (latest[0] && isTerminal(latest[0])) await this.finish(record.id);
      return downloadId;
    } catch (error) {
      // Once Chrome returns a download ID, the persisted URL and Blob are needed to
      // reconcile a worker restart. A rejected downloads API call is safe to clean up.
      if (!acceptedByChrome) {
        const current = await this.dependencies.pendingDownloads
          .get(initial.id)
          .catch(() => undefined);
        if (current) {
          const raced = await this.findExisting(current).catch(() => undefined);
          if (raced) {
            await this.dependencies.pendingDownloads.update(initial.id, { downloadId: raced.id });
            if (isTerminal(raced)) await this.finish(initial.id);
            return raced.id;
          }
        }
        await this.finish(initial.id).catch(() => undefined);
      }
      throw error;
    } finally {
      await release();
    }
  }

  private async findExisting(
    record: PendingDownloadRecord,
    currentUrl?: string,
  ): Promise<DownloadItem | undefined> {
    if (record.downloadId !== undefined) {
      const byId = await this.dependencies.downloads.search({ id: record.downloadId });
      if (byId[0]) return byId[0];
    }
    const url = record.objectUrl ?? currentUrl;
    if (url !== undefined) {
      const byUrl = await this.dependencies.downloads.search({ url });
      if (byUrl[0]) return byUrl[0];
    }
    return undefined;
  }

  private async finish(id: string): Promise<void> {
    if (this.activeCleanup.has(id)) return;
    this.activeCleanup.add(id);
    try {
      await this.dependencies.runtime
        .sendMessage({
          type: "web-assist.offscreen.download.revoke",
          requestId: crypto.randomUUID(),
          downloadId: id,
        })
        .catch(() => undefined);
      await this.dependencies.pendingDownloads.delete(id);
      await this.dependencies.coordinator.finishPersistent(id);
    } finally {
      this.activeCleanup.delete(id);
    }
  }
}

function offscreenUrl(value: unknown): string {
  if (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    value.ok === true &&
    "url" in value &&
    typeof value.url === "string" &&
    value.url.startsWith("blob:")
  ) {
    return value.url;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "string"
  ) {
    throw new Error(value.error);
  }
  throw new Error("Offscreen document did not create a download URL");
}

function isTerminal(item: DownloadItem): boolean {
  return item.state === "complete" || item.state === "interrupted";
}

const MAX_FILENAME_LENGTH = 255;

/**
 * chrome.downloads treats "/" as a subdirectory, so path separators must be
 * flattened rather than re-joined: a page-controlled filename could otherwise
 * write outside the user's download folder. Control characters are stripped and
 * the length cap counts code points, because slicing UTF-16 units can leave a
 * lone surrogate behind.
 */
export function sanitizeDownloadFilename(filename: string): string {
  const segments = filename
    .split(/[\\/]+/u)
    .map((segment) =>
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control chars are exactly what we strip.
      segment.replace(/[\u0000-\u001f\u007f]/gu, "").trim(),
    )
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
  const safe = Array.from(segments.join("_")).slice(0, MAX_FILENAME_LENGTH).join("").trim();
  return safe && safe !== "." && safe !== ".." ? safe : "download";
}
