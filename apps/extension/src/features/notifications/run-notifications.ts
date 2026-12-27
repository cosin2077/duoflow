import { conversationActivityLabels, deriveRunConversationActivity } from "@duoflow/agent-core";
import { PRODUCT_NAME } from "@duoflow/brand";
import {
  type AgentRun,
  type NotificationSoundMode,
  type RunEventType,
  type RunId,
  RunIdSchema,
  type UiLocalePreference,
} from "@duoflow/contracts";
import { createTranslator, resolveLocale, type TranslateFn } from "@duoflow/i18n";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { selectCanonicalRunsByConversation } from "../agent/canonical-run";
import { presentError } from "../chat/error-presentation";
import type { NotificationSoundKind } from "./notification-sound";

interface ActionApi {
  setBadgeText(details: { text: string }): Promise<void>;
  setBadgeBackgroundColor(details: { color: string }): Promise<void>;
  setTitle(details: { title: string }): Promise<void>;
  setIcon?(details: { path: Record<number, string> }): Promise<void>;
}

const ACTIVE_ACTION_ICON_PATH: Record<number, string> = {
  16: "icons/icon-16.png",
  32: "icons/icon-32.png",
  48: "icons/icon-48.png",
  128: "icons/icon-128.png",
};

const PAUSED_ACTION_ICON_PATH: Record<number, string> = {
  16: "icons/icon-16-off.png",
  32: "icons/icon-32-off.png",
  48: "icons/icon-48-off.png",
  128: "icons/icon-128-off.png",
};

interface NotificationOptions {
  type: "basic";
  iconUrl: string;
  title: string;
  message: string;
  priority: number;
}

interface NotificationsApi {
  create(notificationId: string, options: NotificationOptions): Promise<string>;
}

interface RunNotificationSettings {
  desktopNotifications: boolean;
  notificationSound?: NotificationSoundMode;
  uiLocale?: UiLocalePreference;
  extensionEnabled?: boolean;
}

export const BADGE_ATTENTION_ACK_STORAGE_KEY = "duoflow.badgeAttentionAck.v1";
export const BADGE_ATTENTION_ITEMS_STORAGE_KEY = "duoflow.badgeAttentionItems.v1";

const FAILED_ATTENTION_TTL_MS = 24 * 60 * 60 * 1000;

export interface BadgeAttentionItem {
  runId: RunId;
  conversationId: AgentRun["conversationId"];
  status: "failed" | "uncertain";
  revision: number;
  updatedAt: number;
  title: string;
  summary?: string;
  targetLabel?: string;
}

export interface BadgeAttentionStorage {
  get(): Promise<Record<string, string>>;
  set(value: Record<string, string>): Promise<void>;
}

export interface RunNotificationDependencies {
  action: ActionApi;
  notifications: NotificationsApi;
  runtime: { getURL(path: string): string };
  settings(): Promise<RunNotificationSettings>;
  isTargetConversationVisible(run: AgentRun): Promise<boolean>;
  shouldDisplayRun?(run: AgentRun): Promise<boolean>;
  conversationTitle?(run: AgentRun): Promise<string | undefined>;
  playSound?(kind: NotificationSoundKind): Promise<void>;
  attentionStorage?: BadgeAttentionStorage;
  onAttentionChange?(items: readonly BadgeAttentionItem[]): void | Promise<void>;
  now?: () => number;
}

export interface RunNotificationSource {
  listRuns(): Promise<AgentRun[]>;
  subscribeSnapshots(listener: (run: AgentRun, eventType: RunEventType) => void): () => void;
}

const activeStatuses = new Set<AgentRun["status"]>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);
const notificationPrefix = "duoflow.run:";
const activePhasePriority = [
  "approval",
  "retrying",
  "waiting",
  "requesting",
  "tool",
  "streaming",
  "preparing",
  "compacting",
  "steering",
  "stopping",
] as const;

function safeTargetLabel(run: AgentRun, t: TranslateFn): string {
  if (!run.target?.url) {
    if (run.contextScope === "unbound") return t("notifications.unboundChat");
    return t("notifications.browserTask");
  }
  const fallback = t("notifications.browserTask");
  try {
    return new URL(run.target.url).hostname || fallback;
  } catch {
    return fallback;
  }
}

async function storedConversationTitle(run: AgentRun): Promise<string | undefined> {
  const database = new DuoFlowDatabase();
  try {
    return (await database.conversations.get(run.conversationId))?.title;
  } finally {
    database.close();
  }
}

function notificationTitle(
  status: AgentRun["status"],
  t: TranslateFn,
  previousStatus?: AgentRun["status"],
  eventType?: RunEventType,
  enteredApproval = false,
): string | undefined {
  if (enteredApproval) {
    return t("notifications.approval", { product: PRODUCT_NAME });
  }
  if (
    eventType === "runtime_recovered" ||
    (previousStatus === "paused" && activeStatuses.has(status))
  ) {
    return t("notifications.recovered", { product: PRODUCT_NAME });
  }
  switch (status) {
    case "completed":
      return t("notifications.completed", { product: PRODUCT_NAME });
    case "failed":
      return t("notifications.failed", { product: PRODUCT_NAME });
    case "uncertain":
      return t("notifications.uncertain", { product: PRODUCT_NAME });
    default:
      return undefined;
  }
}

function notificationSoundKind(
  status: AgentRun["status"],
  enteredApproval: boolean,
): NotificationSoundKind | undefined {
  if (enteredApproval) return "approval";
  if (status === "completed") return "completed";
  if (status === "failed" || status === "uncertain") return "failed";
  return undefined;
}

export function runIdFromNotification(notificationId: string): RunId | undefined {
  if (!notificationId.startsWith(notificationPrefix)) return undefined;
  const value = notificationId.slice(notificationPrefix.length).split(":", 1)[0];
  const parsed = RunIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function attentionMarker(run: Pick<AgentRun, "id" | "revision">): string {
  return `${run.id}:${run.revision}`;
}

function truncateTooltipTitle(raw: string): string {
  const trimmed = raw.replace(/\s+/gu, " ").trim();
  if (trimmed.length <= 28) return trimmed;
  return `${trimmed.slice(0, 27)}…`;
}

export class RunNotificationService {
  private readonly runs = new Map<RunId, AgentRun>();
  /** Per-run dedupe keys; pruned to the live run set so a long-lived worker cannot grow forever. */
  private readonly notified = new Map<RunId, Set<string>>();
  /** Per-conversation acknowledged failure/uncertain markers (`runId:revision`). */
  private readonly acknowledged = new Map<string, string>();
  private latestAttentionItems: BadgeAttentionItem[] = [];
  private extensionEnabled = true;

  constructor(private readonly dependencies: RunNotificationDependencies) {}

  static notificationId(run: AgentRun): string {
    return `${notificationPrefix}${run.id}:${run.status}:${run.revision}`;
  }

  async hydrate(runs: readonly AgentRun[]): Promise<void> {
    this.runs.clear();
    for (const run of runs) {
      if (this.dependencies.shouldDisplayRun && !(await this.dependencies.shouldDisplayRun(run))) {
        continue;
      }
      this.runs.set(run.id, run);
    }
    for (const runId of this.notified.keys()) {
      if (!this.runs.has(runId)) this.notified.delete(runId);
    }
    if (this.dependencies.attentionStorage) {
      const stored = await this.dependencies.attentionStorage.get().catch(() => ({}));
      this.acknowledged.clear();
      for (const [conversationId, marker] of Object.entries(stored)) {
        if (typeof marker === "string" && marker.length > 0) {
          this.acknowledged.set(conversationId, marker);
        }
      }
      if (this.pruneAcknowledged()) {
        await this.persistAcknowledged();
      }
    }
    const settings = await this.dependencies.settings().catch(() => undefined);
    if (typeof settings?.extensionEnabled === "boolean") {
      this.extensionEnabled = settings.extensionEnabled;
    }
    await this.refreshBadge();
  }

  async setExtensionEnabled(enabled: boolean): Promise<void> {
    this.extensionEnabled = enabled;
    await this.refreshBadge();
  }

  async listAttentionItems(): Promise<BadgeAttentionItem[]> {
    const items = await this.buildAttentionItems();
    this.latestAttentionItems = items;
    return items;
  }

  async acknowledgeRun(runId: RunId): Promise<BadgeAttentionItem[]> {
    const canonical = selectCanonicalRunsByConversation([...this.runs.values()]);
    let changed = false;
    for (const run of canonical.values()) {
      if (run.id === runId && (run.status === "failed" || run.status === "uncertain")) {
        const marker = attentionMarker(run);
        if (this.acknowledged.get(run.conversationId) !== marker) {
          this.acknowledged.set(run.conversationId, marker);
          changed = true;
        }
      }
    }
    if (changed) {
      await this.persistAcknowledged();
      await this.refreshBadge();
    }
    return this.latestAttentionItems;
  }

  async acknowledgeConversations(conversationIds: readonly string[]): Promise<boolean> {
    if (conversationIds.length === 0) return false;
    const targets = new Set(conversationIds);
    const canonical = selectCanonicalRunsByConversation([...this.runs.values()]);
    let changed = false;
    for (const [conversationId, run] of canonical.entries()) {
      if (!targets.has(conversationId)) continue;
      if (run.status !== "failed" && run.status !== "uncertain") continue;
      const marker = attentionMarker(run);
      if (this.acknowledged.get(conversationId) !== marker) {
        this.acknowledged.set(conversationId, marker);
        changed = true;
      }
    }
    if (!changed) return false;
    await this.persistAcknowledged();
    await this.refreshBadge();
    return true;
  }

  async acknowledgeAll(): Promise<BadgeAttentionItem[]> {
    const attentionRuns = this.selectUnacknowledgedAttentionRuns();
    if (attentionRuns.length === 0) return [];
    for (const run of attentionRuns) {
      this.acknowledged.set(run.conversationId, attentionMarker(run));
    }
    await this.persistAcknowledged();
    await this.refreshBadge();
    return this.latestAttentionItems;
  }

  private pruneAcknowledged(): boolean {
    const canonical = selectCanonicalRunsByConversation([...this.runs.values()]);
    let changed = false;
    for (const conversationId of [...this.acknowledged.keys()]) {
      const run = canonical.get(conversationId);
      if (!run || (run.status !== "failed" && run.status !== "uncertain")) {
        this.acknowledged.delete(conversationId);
        changed = true;
      }
    }
    return changed;
  }

  private async persistAcknowledged(): Promise<void> {
    if (!this.dependencies.attentionStorage) return;
    await this.dependencies.attentionStorage
      .set(Object.fromEntries(this.acknowledged.entries()))
      .catch(() => undefined);
  }

  private selectUnacknowledgedAttentionRuns(): AgentRun[] {
    const now = (this.dependencies.now ?? Date.now)();
    const canonical = [...selectCanonicalRunsByConversation([...this.runs.values()]).values()];
    return canonical
      .filter((run) => {
        if (run.status !== "failed" && run.status !== "uncertain") return false;
        if (
          run.status === "failed" &&
          run.updatedAt >= 1_000_000_000_000 &&
          now - run.updatedAt > FAILED_ATTENTION_TTL_MS
        ) {
          return false;
        }
        return this.acknowledged.get(run.conversationId) !== attentionMarker(run);
      })
      .sort((left, right) => {
        if (left.status !== right.status) {
          return left.status === "uncertain" ? -1 : 1;
        }
        return right.updatedAt - left.updatedAt;
      });
  }

  private async buildAttentionItems(): Promise<BadgeAttentionItem[]> {
    const attentionRuns = this.selectUnacknowledgedAttentionRuns();
    if (attentionRuns.length === 0) return [];
    const settings = await this.dependencies.settings().catch(() => undefined);
    const browserLang = typeof chrome !== "undefined" ? chrome.i18n?.getUILanguage?.() : undefined;
    const t = createTranslator(
      resolveLocale(settings?.uiLocale ?? (browserLang ? "system" : "zh-CN"), browserLang),
    );
    const titleLookup = this.dependencies.conversationTitle ?? storedConversationTitle;
    return Promise.all(
      attentionRuns.map(async (run) => {
        const rawTitle = (await titleLookup(run).catch(() => undefined))?.trim();
        const title = rawTitle || t("notifications.untitledChat");
        const summary =
          run.status === "failed" && run.taskError?.message
            ? presentError(run.taskError.message).summary
            : run.status === "uncertain"
              ? t("notifications.uncertain", { product: PRODUCT_NAME })
              : undefined;
        const targetLabel = safeTargetLabel(run, t);
        return {
          runId: run.id,
          conversationId: run.conversationId,
          status: run.status as "failed" | "uncertain",
          revision: run.revision,
          updatedAt: run.updatedAt,
          title,
          ...(summary ? { summary } : {}),
          ...(targetLabel ? { targetLabel } : {}),
        };
      }),
    );
  }

  async handleSnapshot(run: AgentRun, eventType?: RunEventType): Promise<void> {
    const previous = this.runs.get(run.id);
    if (previous && previous.revision > run.revision) {
      if (eventType === "runtime_recovered") {
        if (
          this.dependencies.shouldDisplayRun &&
          !(await this.dependencies.shouldDisplayRun(run))
        ) {
          return;
        }
        await this.notifySnapshot(run, previous.status, eventType);
      }
      return;
    }
    if (previous && previous.revision === run.revision && eventType === undefined) {
      return;
    }
    const statusUnchanged = previous !== undefined && previous.status === run.status;
    const previousPhase = previous ? deriveRunConversationActivity(previous).phase : undefined;
    const currentPhase = deriveRunConversationActivity(run).phase;
    const enteredApproval = currentPhase === "approval" && previousPhase !== "approval";
    if (statusUnchanged && !enteredApproval && eventType !== "runtime_recovered") {
      this.runs.set(run.id, run);
      return;
    }
    if (this.dependencies.shouldDisplayRun && !(await this.dependencies.shouldDisplayRun(run))) {
      this.runs.delete(run.id);
      await this.refreshBadge();
      return;
    }
    this.runs.set(run.id, run);
    try {
      await this.refreshBadge();
    } catch (error) {
      if (previous) this.runs.set(run.id, previous);
      else this.runs.delete(run.id);
      throw error;
    }
    if (!previous || (statusUnchanged && !enteredApproval && eventType === undefined)) return;
    // The run state and the badge are already committed: a desktop notification that cannot be
    // created is a missing nicety, never a reason to roll the run back or to fail the caller.
    await this.notifySnapshot(run, previous.status, eventType, enteredApproval);
  }

  private async notifySnapshot(
    run: AgentRun,
    previousStatus: AgentRun["status"],
    eventType?: RunEventType,
    enteredApproval = false,
  ): Promise<void> {
    const settings = await this.dependencies.settings();
    const browserLang = typeof chrome !== "undefined" ? chrome.i18n?.getUILanguage?.() : undefined;
    const t = createTranslator(
      resolveLocale(settings.uiLocale ?? (browserLang ? "system" : "zh-CN"), browserLang),
    );
    const title = notificationTitle(run.status, t, previousStatus, eventType, enteredApproval);
    const soundKind = notificationSoundKind(run.status, enteredApproval);
    const soundMode: NotificationSoundMode = settings.notificationSound ?? "background_only";
    const wantDesktop = Boolean(title && settings.desktopNotifications);
    const wantSound = Boolean(soundKind && this.dependencies.playSound && soundMode !== "off");
    if (!wantDesktop && !wantSound) return;

    const visible = await this.dependencies.isTargetConversationVisible(run);
    const shouldShowDesktop = wantDesktop && !visible;
    const shouldPlaySound = wantSound && (soundMode === "always" || !visible);
    if (!shouldShowDesktop && !shouldPlaySound) return;

    // One OS notification / chime per run outcome (or per distinct approval pause), regardless of
    // revision churn.
    const outcomeKey = enteredApproval
      ? `approval:${run.activity?.startedAt ?? run.revision}`
      : run.status;
    const revisionKey = `${outcomeKey}:${run.revision}`;
    const notified = this.notified.get(run.id);
    const keys = notified ?? new Set<string>();
    this.notified.set(run.id, keys);

    if (shouldShowDesktop && title) {
      const desktopOutcomeKey = `desktop:${outcomeKey}`;
      const desktopRevisionKey = `desktop:${revisionKey}`;
      if (!keys.has(desktopOutcomeKey) && !keys.has(desktopRevisionKey)) {
        keys.add(desktopOutcomeKey);
        const notificationId = RunNotificationService.notificationId(run);
        const approvalDetail =
          enteredApproval && run.activity?.detail?.trim()
            ? ` · ${run.activity.detail.trim().slice(0, 80)}`
            : "";
        const reason =
          run.status === "failed" && run.taskError?.message
            ? ` · ${presentError(run.taskError.message).summary}`
            : approvalDetail;
        const titleLookup = this.dependencies.conversationTitle ?? storedConversationTitle;
        const conversationTitle =
          (await titleLookup(run).catch(() => undefined))?.trim() ||
          t("notifications.untitledChat");
        const options = {
          type: "basic",
          iconUrl: this.dependencies.runtime.getURL("icons/icon-128.png"),
          title,
          message: `${conversationTitle} · ${safeTargetLabel(run, t)}${reason}`,
          priority: run.status === "completed" ? 0 : 2,
        } as const;
        // A failing OS notification must not fail the caller: the badge is already refreshed and the
        // run state is already applied. One *degraded* retry (quiet priority instead of alerting),
        // then give up rather than repeat the identical request that just failed.
        try {
          await this.dependencies.notifications.create(notificationId, options);
        } catch {
          await this.dependencies.notifications
            .create(notificationId, { ...options, priority: 0 })
            .catch(() => undefined);
        }
        keys.add(desktopRevisionKey);
      }
    }

    if (shouldPlaySound && soundKind && this.dependencies.playSound) {
      const soundOutcomeKey = `sound:${outcomeKey}`;
      if (!keys.has(soundOutcomeKey)) {
        keys.add(soundOutcomeKey);
        await this.dependencies.playSound(soundKind).catch(() => undefined);
      }
    }
  }

  private async refreshBadge(): Promise<void> {
    // Derive badge state from each conversation's canonical run and ignore acknowledged alerts
    // (or stale >24h failures) so historical errors never pin the "!" alert badge forever.
    if (this.pruneAcknowledged()) {
      await this.persistAcknowledged();
    }
    const runs = [...selectCanonicalRunsByConversation([...this.runs.values()]).values()];
    const attentionItems = await this.buildAttentionItems();
    this.latestAttentionItems = attentionItems;
    const uncertain = attentionItems.some((item) => item.status === "uncertain");
    const failed = attentionItems.some((item) => item.status === "failed");
    const needsAttention = attentionItems.length > 0;
    const activeRuns = runs.filter((run) => activeStatuses.has(run.status));
    const active = activeRuns.length;
    const activePhase = activeRuns
      .map((run) => deriveRunConversationActivity(run).phase)
      .sort(
        (left, right) =>
          activePhasePriority.indexOf(left as (typeof activePhasePriority)[number]) -
          activePhasePriority.indexOf(right as (typeof activePhasePriority)[number]),
      )[0];
    const paused = !this.extensionEnabled;
    const text =
      paused && active === 0
        ? "OFF"
        : needsAttention
          ? "!"
          : active > 0
            ? String(Math.min(active, 99))
            : "";
    const color = paused && active === 0 ? "#64748b" : needsAttention ? "#dc2626" : "#5b4cf0";
    const leadItem = attentionItems[0];
    const leadTitle = leadItem ? truncateTooltipTitle(leadItem.title) : "";
    const attentionTitle =
      attentionItems.length > 1
        ? `${PRODUCT_NAME}：${attentionItems.length} 个任务需要查看（${leadTitle} 等）· 点击打开`
        : uncertain
          ? leadTitle
            ? `${PRODUCT_NAME}：有任务需要确认（${leadTitle}）· 点击打开查看`
            : `${PRODUCT_NAME}：有任务需要确认`
          : failed
            ? leadTitle
              ? `${PRODUCT_NAME}：有任务失败（${leadTitle}）· 点击打开查看`
              : `${PRODUCT_NAME}：有任务失败`
            : "";
    const baseTitle = needsAttention
      ? attentionTitle
      : active > 0
        ? `${PRODUCT_NAME}：${active} 个任务运行中 · ${conversationActivityLabels[activePhase ?? "idle"]}`
        : `${PRODUCT_NAME}`;
    const title = paused ? `${PRODUCT_NAME}（已暂停）` : baseTitle;
    await Promise.all([
      this.dependencies.action.setIcon?.({
        path: paused ? PAUSED_ACTION_ICON_PATH : ACTIVE_ACTION_ICON_PATH,
      }),
      this.dependencies.action.setBadgeText({ text }),
      this.dependencies.action.setBadgeBackgroundColor({ color }),
      this.dependencies.action.setTitle({ title }),
    ]);
    await Promise.resolve(this.dependencies.onAttentionChange?.(attentionItems)).catch(
      () => undefined,
    );
  }
}

export async function connectRunNotifications(
  service: RunNotificationService,
  source: RunNotificationSource,
): Promise<() => void> {
  let hydrated = false;
  const pending: Array<{ run: AgentRun; eventType: RunEventType }> = [];
  const unsubscribe = source.subscribeSnapshots((run, eventType) => {
    if (!hydrated) {
      pending.push({ run, eventType });
      return;
    }
    void service.handleSnapshot(run, eventType).catch(() => undefined);
  });
  try {
    await service.hydrate(await source.listRuns());
    while (pending.length > 0) {
      const update = pending.shift();
      // Same tolerance as the live path above: one failed notification must not abort hydration
      // and, through the catch below, tear down the subscription that feeds badge and toasts.
      if (update) await service.handleSnapshot(update.run, update.eventType).catch(() => undefined);
    }
    hydrated = true;
    return unsubscribe;
  } catch (error) {
    unsubscribe();
    throw error;
  }
}
