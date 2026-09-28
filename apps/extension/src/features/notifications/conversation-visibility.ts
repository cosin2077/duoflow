const STORAGE_KEY = "webAssist.conversationVisibility";
const ENTRY_TTL_MS = 60_000;

interface VisibilityEntry {
  conversationIds: string[];
  updatedAt: number;
  tabId?: number;
}

interface VisibilityStore {
  get(key: string): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface ConversationVisibilityReport {
  documentId: string;
  conversationIds: readonly string[];
  tabId?: number;
}

export class ConversationVisibilityRegistry {
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: VisibilityStore,
    private readonly now: () => number = Date.now,
  ) {}

  report(report: ConversationVisibilityReport): Promise<void> {
    return this.serial(async () => {
      const entries = await this.readEntries();
      const conversationIds = [...new Set(report.conversationIds.filter(Boolean))];
      if (conversationIds.length === 0) delete entries[report.documentId];
      else {
        entries[report.documentId] = {
          conversationIds,
          updatedAt: this.now(),
          ...(report.tabId === undefined ? {} : { tabId: report.tabId }),
        };
      }
      await this.writeEntries(entries);
    });
  }

  isVisible(conversationId: string, tabId: number): Promise<boolean> {
    return this.serial(async () => {
      const entries = await this.readEntries();
      const now = this.now();
      let changed = false;
      for (const [documentId, entry] of Object.entries(entries)) {
        if (now - entry.updatedAt > ENTRY_TTL_MS) {
          delete entries[documentId];
          changed = true;
        }
      }
      if (changed) await this.writeEntries(entries);
      return Object.values(entries).some(
        (entry) => entry.tabId === tabId && entry.conversationIds.includes(conversationId),
      );
    });
  }

  private async readEntries(): Promise<Record<string, VisibilityEntry>> {
    const stored = (await this.storage.get(STORAGE_KEY))[STORAGE_KEY];
    if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return {};
    const entries: Record<string, VisibilityEntry> = {};
    for (const [documentId, value] of Object.entries(stored)) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      const candidate = value as Partial<VisibilityEntry>;
      if (
        !Array.isArray(candidate.conversationIds) ||
        !candidate.conversationIds.every((id) => typeof id === "string") ||
        typeof candidate.updatedAt !== "number" ||
        !Number.isFinite(candidate.updatedAt) ||
        (candidate.tabId !== undefined && typeof candidate.tabId !== "number")
      ) {
        continue;
      }
      entries[documentId] = {
        conversationIds: candidate.conversationIds,
        updatedAt: candidate.updatedAt,
        ...(candidate.tabId === undefined ? {} : { tabId: candidate.tabId }),
      };
    }
    return entries;
  }

  private writeEntries(entries: Record<string, VisibilityEntry>): Promise<void> {
    return Object.keys(entries).length === 0
      ? this.storage.remove(STORAGE_KEY)
      : this.storage.set({ [STORAGE_KEY]: entries });
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
