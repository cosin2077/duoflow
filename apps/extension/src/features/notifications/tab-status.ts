import type { AgentRun, CanonicalMessage } from "@web-assist/contracts";
import { currentTaskCycleId } from "../agent/task-usage";

type ManagedStatus = "running" | "approval" | "input" | "success" | "error";
export type TabSession = { run: AgentRun; messages: readonly CanonicalMessage[] };
const activeStatuses = new Set<AgentRun["status"]>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);
const markers: Partial<Record<ManagedStatus, string>> = {
  approval: "[需确认]",
  input: "[需回复]",
  success: "[完成]",
  error: "[失败]",
};
export function needsUserInput(session: TabSession): boolean {
  if (["aborted", "failed", "uncertain", "paused"].includes(session.run.status)) return false;
  const cycle = currentTaskCycleId(session.messages);
  return session.messages.some(
    ({ userInput }) =>
      userInput &&
      userInput.runId === session.run.id &&
      userInput.taskCycleId === cycle &&
      ["pending", "filling"].includes(userInput.status),
  );
}
function activeStatus(sessions: readonly TabSession[]): ManagedStatus | undefined {
  if (
    sessions.some(({ run }) => activeStatuses.has(run.status) && run.activity?.phase === "approval")
  )
    return "approval";
  if (sessions.some(needsUserInput)) return "input";
  if (sessions.some(({ run }) => activeStatuses.has(run.status))) return "running";
  return undefined;
}

export class TabStatusController {
  private sessions: readonly TabSession[] = [];
  private previousStatuses = new Map<string, AgentRun["status"]>();
  private mode: ManagedStatus | undefined;
  private pendingOutcome: "success" | "error" | undefined;
  private baseTitle: string;
  private appliedTitle: string | undefined;
  private readonly abort = new AbortController();
  private readonly observer?: MutationObserver;
  private observedTitle?: Element;

  constructor(private readonly document: Document) {
    this.baseTitle = document.title;
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    document.defaultView?.addEventListener("focus", this.restoreForeground);
    document.defaultView?.addEventListener("pageshow", this.restoreForeground);
    const Observer = document.defaultView?.MutationObserver;
    if (document.head && Observer) {
      // Watch the title element, not the whole document: a content script runs on arbitrary hosts,
      // and childList+characterData over documentElement fires on every unrelated mutation of a
      // busy page (chat streams, countdowns) only to re-read the same unchanged title. `head` is
      // watched shallowly and only to notice the title element itself being created or replaced.
      this.observer = new Observer(() => {
        this.observeTitle();
        this.handleDocumentMutation();
      });
      this.observeTitle();
    }
  }

  update(sessions: readonly TabSession[]): void {
    if (this.abort.signal.aborted) return;
    const previouslyActive = activeStatus(this.sessions);
    this.sessions = sessions;
    const active = activeStatus(sessions);
    if (active && !previouslyActive) this.pendingOutcome = undefined;
    for (const session of sessions) {
      const prior = this.previousStatuses.get(session.run.id);
      if (!prior || !activeStatuses.has(prior)) continue;
      if (["failed", "uncertain"].includes(session.run.status)) this.pendingOutcome = "error";
      else if (
        session.run.status === "completed" &&
        !needsUserInput(session) &&
        this.pendingOutcome !== "error"
      )
        this.pendingOutcome = "success";
    }
    this.previousStatuses = new Map(sessions.map(({ run }) => [run.id, run.status]));
    if (!this.document.hidden) {
      this.pendingOutcome = undefined;
      this.restore();
    } else if (active) this.apply(active);
    else if (this.pendingOutcome) this.apply(this.pendingOutcome);
    else if (this.mode && !["success", "error"].includes(this.mode)) this.restore();
  }

  dispose(): void {
    this.abort.abort();
    this.document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.document.defaultView?.removeEventListener("focus", this.restoreForeground);
    this.document.defaultView?.removeEventListener("pageshow", this.restoreForeground);
    this.observer?.disconnect();
    this.restore();
  }
  private readonly handleVisibilityChange = () => {
    if (!this.document.hidden) {
      this.pendingOutcome = undefined;
      this.restore();
      return;
    }
    const status = activeStatus(this.sessions);
    if (status) this.apply(status);
  };
  private readonly restoreForeground = () => {
    if (this.document.hidden || this.abort.signal.aborted) return;
    this.pendingOutcome = undefined;
    this.restore();
  };
  /**
   * Keep the observer pointed at the live title element; hosts replace it on SPA navigation.
   * `head` is watched shallowly only so that a replaced `<title>` is noticed at all.
   */
  private observeTitle(): void {
    const head = this.document.head;
    const title = head?.querySelector("title");
    if (!this.observer || !head || !title || title === this.observedTitle) return;
    this.observedTitle = title;
    this.observer.disconnect();
    this.observer.observe(head, { childList: true });
    this.observer.observe(title, { childList: true, characterData: true, subtree: true });
  }
  private captureTitle(): void {
    const title = this.document.title;
    if (title === this.appliedTitle) return;
    // A host countdown may retain our previous complete title inside its new title.
    this.baseTitle =
      this.appliedTitle && this.appliedTitle !== this.baseTitle && title.includes(this.appliedTitle)
        ? title.replace(this.appliedTitle, this.baseTitle)
        : title;
  }
  private handleDocumentMutation(): void {
    if (!this.document.hidden) {
      if (this.mode) this.restoreForeground();
      this.baseTitle = this.document.title;
      return;
    }
    if (!this.mode) {
      this.baseTitle = this.document.title;
      return;
    }
    this.captureTitle();
    this.setTitle(this.mode);
  }
  private apply(status: ManagedStatus): void {
    this.captureTitle();
    this.mode = status;
    this.setTitle(status);
  }
  private setTitle(status: ManagedStatus): void {
    const marker = markers[status];
    this.appliedTitle = marker ? `${marker} ${this.baseTitle}`.trim() : this.baseTitle;
    if (this.document.title !== this.appliedTitle) this.document.title = this.appliedTitle;
  }
  private restore(): void {
    if (this.mode) {
      this.captureTitle();
      if (this.document.title !== this.baseTitle) this.document.title = this.baseTitle;
    }
    this.mode = undefined;
    this.appliedTitle = undefined;
  }
}
