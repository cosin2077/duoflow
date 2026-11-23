import { conversationActivityLabels, deriveRunConversationActivity } from "@web-assist/agent-core";
import { PRODUCT_NAME } from "@web-assist/brand";
import {
  type AgentRun,
  type RunEventType,
  type RunId,
  RunIdSchema,
  type UiLocalePreference,
} from "@web-assist/contracts";
import { createTranslator, resolveLocale, type TranslateFn } from "@web-assist/i18n";
import { WebAssistDatabase } from "../../platform/storage/database";
import { selectCanonicalRunsByConversation } from "../agent/canonical-run";
import { presentError } from "../chat/error-presentation";

interface ActionApi {
  setBadgeText(details: { text: string }): Promise<void>;
  setBadgeBackgroundColor(details: { color: string }): Promise<void>;
  setTitle(details: { title: string }): Promise<void>;
}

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
  uiLocale?: UiLocalePreference;
}

export interface RunNotificationDependencies {
  action: ActionApi;
  notifications: NotificationsApi;
  runtime: { getURL(path: string): string };
  settings(): Promise<RunNotificationSettings>;
  isTargetConversationVisible(run: AgentRun): Promise<boolean>;
  shouldDisplayRun?(run: AgentRun): Promise<boolean>;
  conversationTitle?(run: AgentRun): Promise<string | undefined>;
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
const notificationPrefix = "web-assist.run:";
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
  const fallback = t("notifications.browserTask");
  if (!run.target?.url) return fallback;
  try {
    return new URL(run.target.url).hostname || fallback;
  } catch {
    return fallback;
  }
}

async function storedConversationTitle(run: AgentRun): Promise<string | undefined> {
  const database = new WebAssistDatabase();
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
): string | undefined {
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

export function runIdFromNotification(notificationId: string): RunId | undefined {
  if (!notificationId.startsWith(notificationPrefix)) return undefined;
  const value = notificationId.slice(notificationPrefix.length).split(":", 1)[0];
  const parsed = RunIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export class RunNotificationService {
  private readonly runs = new Map<RunId, AgentRun>();
  /** Per-run dedupe keys; pruned to the live run set so a long-lived worker cannot grow forever. */
  private readonly notified = new Map<RunId, Set<string>>();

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
    await this.refreshBadge();
  }

  async handleSnapshot(run: AgentRun, eventType?: RunEventType): Promise<void> {
    if (this.dependencies.shouldDisplayRun && !(await this.dependencies.shouldDisplayRun(run))) {
      this.runs.delete(run.id);
      await this.refreshBadge();
      return;
    }
    const previous = this.runs.get(run.id);
    if (previous && previous.revision > run.revision) {
      if (eventType === "runtime_recovered") {
        await this.notifySnapshot(run, previous.status, eventType);
      }
      return;
    }
    if (previous && previous.revision === run.revision && eventType === undefined) {
      return;
    }
    const statusUnchanged = previous !== undefined && previous.status === run.status;
    this.runs.set(run.id, run);
    if (statusUnchanged && eventType !== "runtime_recovered") {
      return;
    }
    try {
      await this.refreshBadge();
    } catch (error) {
      if (previous) this.runs.set(run.id, previous);
      else this.runs.delete(run.id);
      throw error;
    }
    if (!previous || (statusUnchanged && eventType === undefined)) return;
    // The run state and the badge are already committed: a desktop notification that cannot be
    // created is a missing nicety, never a reason to roll the run back or to fail the caller.
    await this.notifySnapshot(run, previous.status, eventType);
  }

  private async notifySnapshot(
    run: AgentRun,
    previousStatus: AgentRun["status"],
    eventType?: RunEventType,
  ): Promise<void> {
    const settings = await this.dependencies.settings();
    const browserLang = typeof chrome !== "undefined" ? chrome.i18n?.getUILanguage?.() : undefined;
    const t = createTranslator(
      resolveLocale(settings.uiLocale ?? (browserLang ? "system" : "zh-CN"), browserLang),
    );
    const title = notificationTitle(run.status, t, previousStatus, eventType);
    if (!title || !settings.desktopNotifications) return;
    // The user is looking at this conversation: the inline result is enough.
    if (await this.dependencies.isTargetConversationVisible(run)) return;

    const notificationId = RunNotificationService.notificationId(run);
    // One OS notification per run outcome, regardless of revision churn.
    const outcomeKey = run.status;
    const revisionKey = `${run.status}:${run.revision}`;
    const notified = this.notified.get(run.id);
    if (notified?.has(outcomeKey) || notified?.has(revisionKey)) return;
    const keys = notified ?? new Set<string>();
    keys.add(outcomeKey);
    this.notified.set(run.id, keys);
    const reason =
      run.status === "failed" && run.taskError?.message
        ? ` · ${presentError(run.taskError.message).summary}`
        : "";
    const titleLookup = this.dependencies.conversationTitle ?? storedConversationTitle;
    const conversationTitle =
      (await titleLookup(run).catch(() => undefined))?.trim() || t("notifications.untitledChat");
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
    keys.add(revisionKey);
  }

  private async refreshBadge(): Promise<void> {
    // Derive badge state from each conversation's canonical run so a historical failed/uncertain
    // run that has since been retried or continued no longer pins the "!" alert badge forever.
    const runs = [...selectCanonicalRunsByConversation([...this.runs.values()]).values()];
    const uncertain = runs.some((run) => run.status === "uncertain");
    const failed = runs.some((run) => run.status === "failed");
    const needsAttention = uncertain || failed;
    const activeRuns = runs.filter((run) => activeStatuses.has(run.status));
    const active = activeRuns.length;
    const activePhase = activeRuns
      .map((run) => deriveRunConversationActivity(run).phase)
      .sort(
        (left, right) =>
          activePhasePriority.indexOf(left as (typeof activePhasePriority)[number]) -
          activePhasePriority.indexOf(right as (typeof activePhasePriority)[number]),
      )[0];
    const text = needsAttention ? "!" : active > 0 ? String(Math.min(active, 99)) : "";
    const title = uncertain
      ? `${PRODUCT_NAME}：有任务需要确认`
      : failed
        ? `${PRODUCT_NAME}：有任务失败`
        : active > 0
          ? `${PRODUCT_NAME}：${active} 个任务运行中 · ${conversationActivityLabels[activePhase ?? "idle"]}`
          : `${PRODUCT_NAME}`;
    await Promise.all([
      this.dependencies.action.setBadgeText({ text }),
      this.dependencies.action.setBadgeBackgroundColor({
        color: needsAttention ? "#dc2626" : "#5b4cf0",
      }),
      this.dependencies.action.setTitle({ title }),
    ]);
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
