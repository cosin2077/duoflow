import { ArtifactIdSchema, RunIdSchema } from "@duoflow/contracts";
import { z } from "zod";

export const SIDE_PANEL_COMPOSE_INTENT_TTL_MS = 60_000;

export const SidePanelComposeContextSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("page"),
      presetPrompt: z.string().trim().min(1).max(2_000).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("selection"),
      text: z.string().trim().min(1).max(20_000),
      prefix: z.string().trim().max(128).optional(),
      suffix: z.string().trim().max(128).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("link"),
      url: z.string().trim().min(1).max(4_096),
      label: z.string().trim().max(240).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("image"),
      srcUrl: z.string().trim().min(1).max(4_096),
    })
    .strict(),
  z
    .object({
      kind: z.literal("artifact"),
      artifactId: ArtifactIdSchema,
      label: z.string().trim().max(240).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("translation_followup"),
      selectedText: z.string().trim().min(1).max(20_000),
      resultText: z.string().trim().min(1).max(20_000),
      mode: z.enum(["translation", "explanation"]),
    })
    .strict(),
]);

export type SidePanelComposeContext = z.infer<typeof SidePanelComposeContextSchema>;

const NavigationSidePanelIntentSchema = z
  .object({
    view: z.enum(["settings", "runs", "source", "clips"]),
    runId: RunIdSchema.optional(),
  })
  .strict();

const FocusRunSidePanelIntentSchema = z
  .object({
    view: z.literal("chat"),
    action: z.literal("focus_run"),
    runId: RunIdSchema,
    intentId: z.string().min(1).max(120).optional(),
    createdAt: z.number().int().nonnegative().optional(),
  })
  .strict();

const ComposeContextSidePanelIntentSchema = z
  .object({
    view: z.literal("chat"),
    action: z.literal("compose_context"),
    intentId: z.string().min(1).max(120),
    createdAt: z.number().int().nonnegative(),
    sourceTabId: z.number().int().nonnegative().optional(),
    sourceUrl: z.string().trim().max(4_096).optional(),
    sourceTitle: z.string().trim().max(240).optional(),
    context: SidePanelComposeContextSchema,
  })
  .strict();

export const SidePanelIntentSchema = z.union([
  NavigationSidePanelIntentSchema,
  FocusRunSidePanelIntentSchema,
  ComposeContextSidePanelIntentSchema,
]);

export type SidePanelIntent = z.infer<typeof SidePanelIntentSchema>;
export type ComposeContextSidePanelIntent = z.infer<typeof ComposeContextSidePanelIntentSchema>;

function isIntentExpired(intent: SidePanelIntent, now: () => number): boolean {
  if (intent.view !== "chat" || intent.action !== "compose_context") return false;
  return now() - intent.createdAt > SIDE_PANEL_COMPOSE_INTENT_TTL_MS;
}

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

export const SIDE_PANEL_INTENT_STORAGE_KEY = "duoflow.side-panel-intent";

export function createSidePanelIntentSource(
  storage: SessionStorageArea,
  changes: StorageChanges,
  now: () => number = Date.now,
): SidePanelIntentSource & { write(intent: SidePanelIntent): Promise<void> } {
  return {
    async write(intent) {
      await storage.set({ [SIDE_PANEL_INTENT_STORAGE_KEY]: SidePanelIntentSchema.parse(intent) });
    },
    async consume() {
      const stored = await storage.get(SIDE_PANEL_INTENT_STORAGE_KEY);
      await storage.remove(SIDE_PANEL_INTENT_STORAGE_KEY);
      const parsed = SidePanelIntentSchema.safeParse(stored[SIDE_PANEL_INTENT_STORAGE_KEY]);
      if (!parsed.success || isIntentExpired(parsed.data, now)) return undefined;
      return parsed.data;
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
        void storage.remove(SIDE_PANEL_INTENT_STORAGE_KEY).catch(() => undefined);
        if (isIntentExpired(parsed.data, now)) return;
        listener(parsed.data);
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
