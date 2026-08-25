import type { AgentRun } from "@web-assist/contracts";

type ManagedStatus = "running" | "success" | "error";

interface FaviconEntry {
  link: HTMLLinkElement;
  originalHref: string | null;
  created: boolean;
}

const activeStatuses = new Set<AgentRun["status"]>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);

function statusTitle(status: ManagedStatus, title: string): string {
  if (status === "running") return `[运行中] ${title}`;
  return `${status === "error" ? "[失败]" : "[完成]"} ${title}`;
}

function faviconDataUrl(status: ManagedStatus): string {
  const badge =
    status === "running"
      ? '<circle cx="16" cy="16" r="11" fill="none" stroke="#6448f5" stroke-width="4" stroke-linecap="round" stroke-dasharray="44 25"/>'
      : status === "success"
        ? '<circle cx="16" cy="16" r="13" fill="#38b96b"/><path d="m9.5 16 4.2 4.2 8.8-9" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'
        : '<circle cx="16" cy="16" r="13" fill="#e94e61"/><path d="M16 8v10" stroke="white" stroke-width="3" stroke-linecap="round"/><circle cx="16" cy="23" r="1.8" fill="white"/>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" data-web-assist-status="true" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="white"/>${badge}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function terminalOutcome(
  previous: ReadonlyMap<string, AgentRun["status"]>,
  runs: readonly AgentRun[],
): ManagedStatus | undefined {
  let completed = false;
  for (const run of runs) {
    const prior = previous.get(run.id);
    if (!prior || !activeStatuses.has(prior)) continue;
    if (run.status === "failed" || run.status === "uncertain") return "error";
    if (run.status === "completed") completed = true;
  }
  return completed ? "success" : undefined;
}

export class TabStatusController {
  private runs: readonly AgentRun[] = [];
  private previousStatuses = new Map<string, AgentRun["status"]>();
  private mode: ManagedStatus | undefined;
  private baseTitle: string;
  private appliedTitle: string | undefined;
  private faviconEntries: FaviconEntry[] = [];
  private readonly observer?: MutationObserver;

  constructor(private readonly document: Document) {
    this.baseTitle = document.title;
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    if (document.documentElement && typeof MutationObserver !== "undefined") {
      this.observer = new MutationObserver(() => this.handleDocumentMutation());
      this.observer.observe(document.documentElement, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
  }

  update(runs: readonly AgentRun[]): void {
    const previous = this.previousStatuses;
    this.runs = runs;
    this.previousStatuses = new Map(runs.map((run) => [run.id, run.status]));
    if (!this.document.hidden) {
      this.restore();
      return;
    }
    if (runs.some((run) => activeStatuses.has(run.status))) {
      this.apply("running");
      return;
    }
    const outcome = terminalOutcome(previous, runs);
    if (outcome) this.apply(outcome);
    else if (this.mode === "running") this.restore();
  }

  dispose(): void {
    this.document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.observer?.disconnect();
    this.restore();
  }

  private readonly handleVisibilityChange = () => {
    if (!this.document.hidden) {
      this.restore();
      return;
    }
    if (this.runs.some((run) => activeStatuses.has(run.status))) this.apply("running");
  };

  private handleDocumentMutation(): void {
    if (!this.mode) {
      this.baseTitle = this.document.title;
      return;
    }
    if (this.document.title !== this.appliedTitle) {
      this.baseTitle = this.document.title;
      this.setTitle(this.mode);
    }
    if (!this.faviconEntries.some(({ link }) => link.isConnected)) {
      this.faviconEntries = [];
      this.setFavicons(this.mode);
    }
  }

  private apply(status: ManagedStatus): void {
    if (!this.mode) this.baseTitle = this.document.title;
    this.mode = status;
    this.setTitle(status);
    this.setFavicons(status);
  }

  private setTitle(status: ManagedStatus): void {
    this.appliedTitle = statusTitle(status, this.baseTitle);
    this.document.title = this.appliedTitle;
  }

  private setFavicons(status: ManagedStatus): void {
    if (this.faviconEntries.length === 0) {
      const existing = [
        ...this.document.querySelectorAll<HTMLLinkElement>(
          'link[rel~="icon"], link[rel="shortcut icon"]',
        ),
      ];
      if (existing.length > 0) {
        this.faviconEntries = existing.map((link) => ({
          link,
          originalHref: link.getAttribute("href"),
          created: false,
        }));
      } else {
        const link = this.document.createElement("link");
        link.rel = "icon";
        this.document.head.append(link);
        this.faviconEntries = [{ link, originalHref: null, created: true }];
      }
    }
    const href = faviconDataUrl(status);
    for (const entry of this.faviconEntries) {
      if (!entry.link.isConnected) continue;
      entry.link.dataset.webAssistStatus = status;
      entry.link.setAttribute("href", href);
    }
  }

  private restore(): void {
    if (this.mode) this.document.title = this.baseTitle;
    this.mode = undefined;
    this.appliedTitle = undefined;
    for (const entry of this.faviconEntries) {
      delete entry.link.dataset.webAssistStatus;
      if (entry.created) entry.link.remove();
      else if (entry.originalHref === null) entry.link.removeAttribute("href");
      else entry.link.setAttribute("href", entry.originalHref);
    }
    this.faviconEntries = [];
  }
}
