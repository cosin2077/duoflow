import { RunIdSchema } from "@web-assist/contracts";
import { z } from "zod";

export const SidePanelIntentSchema = z
  .object({
    view: z.enum(["settings", "runs", "source"]),
    runId: RunIdSchema.optional(),
  })
  .strict();

export type SidePanelIntent = z.infer<typeof SidePanelIntentSchema>;

interface SessionStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

interface StorageChanges {
  addListener(
    listener: (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string,
    ) => void,
  ): void;
  removeListener(
    listener: (
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      areaName: string,
    ) => void,
  ): void;
}

export interface SidePanelIntentSource {
  consume(): Promise<SidePanelIntent | undefined>;
  subscribe(listener: (intent: SidePanelIntent) => void): () => void;
}

export const SIDE_PANEL_INTENT_STORAGE_KEY = "web-assist.side-panel-intent";

export function createSidePanelIntentSource(
  storage: SessionStorageArea,
  changes: StorageChanges,
): SidePanelIntentSource & { write(intent: SidePanelIntent): Promise<void> } {
  return {
    async write(intent) {
      await storage.set({ [SIDE_PANEL_INTENT_STORAGE_KEY]: SidePanelIntentSchema.parse(intent) });
    },
    async consume() {
      const stored = await storage.get(SIDE_PANEL_INTENT_STORAGE_KEY);
      await storage.remove(SIDE_PANEL_INTENT_STORAGE_KEY);
      const parsed = SidePanelIntentSchema.safeParse(stored[SIDE_PANEL_INTENT_STORAGE_KEY]);
      return parsed.success ? parsed.data : undefined;
    },
    subscribe(listener) {
      const handleChange = (
        storageChanges: Record<string, { oldValue?: unknown; newValue?: unknown }>,
        areaName: string,
      ) => {
        if (areaName !== "session") return;
        const parsed = SidePanelIntentSchema.safeParse(
          storageChanges[SIDE_PANEL_INTENT_STORAGE_KEY]?.newValue,
        );
        if (!parsed.success) return;
        listener(parsed.data);
        void storage.remove(SIDE_PANEL_INTENT_STORAGE_KEY).catch(() => undefined);
      };
      changes.addListener(handleChange);
      return () => changes.removeListener(handleChange);
    },
  };
}

export const chromeSidePanelIntentSource = {
  write: (intent: SidePanelIntent) =>
    createSidePanelIntentSource(chrome.storage.session, chrome.storage.onChanged).write(intent),
  consume: () =>
    createSidePanelIntentSource(chrome.storage.session, chrome.storage.onChanged).consume(),
  subscribe: (listener: (intent: SidePanelIntent) => void) =>
    createSidePanelIntentSource(chrome.storage.session, chrome.storage.onChanged).subscribe(
      listener,
    ),
};
