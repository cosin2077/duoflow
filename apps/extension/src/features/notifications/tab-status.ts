import type { AgentRun, CanonicalMessage } from "@web-assist/contracts";
import { currentTaskCycleId } from "../agent/task-usage";
import { readTabFavicon } from "./tab-favicon";

type ManagedStatus = "running" | "approval" | "input" | "success" | "error";
export type TabSession = { run: AgentRun; messages: readonly CanonicalMessage[] };
interface FaviconEntry {
  link: HTMLLinkElement;
  originalHref: string | null;
  originalType: string | null;
  appliedHref?: string | undefined;
  created: boolean;
  sequence: number;
}
const activeStatuses = new Set<AgentRun["status"]>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);
const colors: Record<ManagedStatus, string> = {
  running: "#3b6de3",
  approval: "#d97706",
  input: "#d97706",
  success: "#16a34a",
  error: "#dc2626",
};
const markers: Partial<Record<ManagedStatus, string>> = {
  approval: "[需确认]",
  input: "[需回复]",
  success: "[完成]",
  error: "[失败]",
};
const selector = 'link[rel~="icon"], link[rel="shortcut icon"]';
const fallbackIcon = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#4f46e5"/><path d="M9 16a7 7 0 1 1 4.5 6.55L9 25l1.1-4A6.96 6.96 0 0 1 9 16Z" fill="white"/></svg>')}`;
function badge(status: ManagedStatus, source: string): string {
  const escaped = source
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" data-web-assist-status="true" width="32" height="32" viewBox="0 0 32 32"><image href="${escaped}" width="32" height="32" preserveAspectRatio="xMidYMid meet"/><circle cx="27" cy="27" r="4" fill="${colors[status]}" stroke="white" stroke-width="2"/></svg>`)}`;
}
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
  private faviconEntries: FaviconEntry[] = [];
  /** Pages whose CSP blocks data: images (e.g. HN) keep their favicon; the title marker remains. */
  private faviconBlocked = false;
  private readonly handleCspViolation = (event: Event) => {
    const violation = event as SecurityPolicyViolationEvent;
    if (!String(violation.blockedURI ?? "").startsWith("data")) return;
    if (this.faviconBlocked) return;
    this.faviconBlocked = true;
    rememberFaviconBlocked(this.document);
    for (const entry of this.faviconEntries) this.restoreEntry(entry);
    this.faviconEntries = [];
  };
  private readonly cache = new Map<string, Promise<string>>();
  private readonly abort = new AbortController();
  private readonly observer?: MutationObserver;

  constructor(
    private readonly document: Document,
    private readonly loadFavicon: (
      url: string,
      signal: AbortSignal,
    ) => Promise<string> = readTabFavicon,
  ) {
    this.baseTitle = document.title;
    // Header CSP is invisible to scripts: after one violation per origin we
    // remember it; meta CSP we can read up front. Either way no data: favicon.
    if (faviconLikelyBlocked(document)) this.faviconBlocked = true;
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    document.addEventListener("securitypolicyviolation", this.handleCspViolation);
    document.defaultView?.addEventListener("focus", this.restoreForeground);
    document.defaultView?.addEventListener("pageshow", this.restoreForeground);
    const Observer = document.defaultView?.MutationObserver;
    if (document.documentElement && Observer) {
      this.observer = new Observer((records) => this.handleDocumentMutation(records));
      this.observer.observe(document.documentElement, {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["href", "rel", "type"],
      });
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
    this.document.removeEventListener("securitypolicyviolation", this.handleCspViolation);
    this.document.defaultView?.removeEventListener("focus", this.restoreForeground);
    this.document.defaultView?.removeEventListener("pageshow", this.restoreForeground);
    this.observer?.disconnect();
    this.restore();
    this.cache.clear();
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
  private captureTitle(): void {
    const title = this.document.title;
    if (title === this.appliedTitle) return;
    // A host countdown may retain our previous complete title inside its new title.
    this.baseTitle =
      this.appliedTitle && this.appliedTitle !== this.baseTitle && title.includes(this.appliedTitle)
        ? title.replace(this.appliedTitle, this.baseTitle)
        : title;
  }
  private handleDocumentMutation(records: readonly MutationRecord[]): void {
    if (!this.document.hidden) {
      const iconsChanged = records.some((record) =>
        record.type === "attributes"
          ? record.target instanceof Element && record.target.matches(selector)
          : [...record.addedNodes].some(
              (node) =>
                node instanceof Element &&
                (node.matches(selector) || node.querySelector(selector) !== null),
            ),
      );
      if (this.mode || this.faviconEntries.length > 0 || iconsChanged) this.restoreForeground();
      this.baseTitle = this.document.title;
      return;
    }
    if (!this.mode) {
      this.baseTitle = this.document.title;
      return;
    }
    this.captureTitle();
    this.setTitle(this.mode);
    this.setFavicons(this.mode);
  }
  private apply(status: ManagedStatus): void {
    this.captureTitle();
    this.mode = status;
    this.setTitle(status);
    this.setFavicons(status);
  }
  private setTitle(status: ManagedStatus): void {
    const marker = markers[status];
    this.appliedTitle = marker ? `${marker} ${this.baseTitle}`.trim() : this.baseTitle;
    if (this.document.title !== this.appliedTitle) this.document.title = this.appliedTitle;
  }
  private setFavicons(status: ManagedStatus): void {
    if (this.faviconBlocked) return;
    const links = [...this.document.querySelectorAll<HTMLLinkElement>(selector)];
    for (const entry of this.faviconEntries) {
      if (!links.includes(entry.link)) this.restoreEntry(entry);
    }
    this.faviconEntries = this.faviconEntries.filter(({ link }) => links.includes(link));
    for (const link of links) {
      if (!this.faviconEntries.some((entry) => entry.link === link)) {
        this.faviconEntries.push(this.captureFavicon(link));
      }
    }
    if (this.faviconEntries.length === 0 && this.document.head) {
      const link = this.document.createElement("link");
      link.rel = "icon";
      this.document.head.append(link);
      this.faviconEntries.push({
        link,
        originalHref: null,
        originalType: null,
        created: true,
        sequence: 0,
      });
    }
    for (const entry of this.faviconEntries) {
      const current = entry.link.getAttribute("href");
      const changed = entry.appliedHref !== undefined && current !== entry.appliedHref;
      if (changed) {
        entry.originalHref = current;
        entry.appliedHref = undefined;
        entry.created = false;
      }
      if (entry.link.getAttribute("type") !== "image/svg+xml")
        entry.originalType = entry.link.getAttribute("type");
      if (
        !changed &&
        entry.link.dataset.webAssistStatus === status &&
        entry.appliedHref !== undefined
      )
        continue;
      entry.link.dataset.webAssistStatus = status;
      entry.link.dataset.webAssistOriginalFaviconHref = entry.originalHref ?? "";
      entry.link.dataset.webAssistOriginalFaviconType = entry.originalType ?? "";
      entry.link.dataset.webAssistCreatedFavicon = String(entry.created);
      let source: string;
      try {
        source = new URL(entry.originalHref || "/favicon.ico", this.document.baseURI).href;
      } catch {
        source = fallbackIcon;
      }
      const sequence = ++entry.sequence;
      this.writeFavicon(
        entry,
        badge(status, source.startsWith("data:image/") ? source : fallbackIcon),
      );
      let pending = this.cache.get(source);
      if (!pending) {
        pending = Promise.resolve()
          .then(() => this.loadFavicon(source, this.abort.signal))
          .catch(() => fallbackIcon);
        if (this.cache.size >= 16) {
          const oldest = this.cache.keys().next().value;
          if (oldest !== undefined) this.cache.delete(oldest);
        }
        this.cache.set(source, pending);
      }
      void pending.then((dataUrl) => {
        if (
          this.abort.signal.aborted ||
          !this.document.hidden ||
          entry.sequence !== sequence ||
          this.mode !== status ||
          !entry.link.isConnected ||
          entry.link.getAttribute("href") !== entry.appliedHref
        )
          return;
        this.writeFavicon(entry, badge(status, dataUrl));
      });
    }
  }
  private writeFavicon(entry: FaviconEntry, href: string): void {
    entry.appliedHref = href;
    entry.link.setAttribute("type", "image/svg+xml");
    if (entry.link.getAttribute("href") !== href) entry.link.setAttribute("href", href);
  }
  private captureFavicon(link: HTMLLinkElement): FaviconEntry {
    const href = link.getAttribute("href");
    const owned = Boolean(
      link.dataset.webAssistStatus &&
        link.dataset.webAssistOriginalFaviconHref !== undefined &&
        href?.startsWith("data:image/svg+xml,") &&
        href.includes(encodeURIComponent('data-web-assist-status="true"')),
    );
    return {
      link,
      originalHref: owned ? link.dataset.webAssistOriginalFaviconHref || null : href,
      originalType: owned
        ? link.dataset.webAssistOriginalFaviconType || null
        : link.getAttribute("type"),
      ...(owned && href ? { appliedHref: href } : {}),
      created: owned && link.dataset.webAssistCreatedFavicon === "true",
      sequence: 0,
    };
  }
  private restoreEntry(entry: FaviconEntry): void {
    entry.sequence++;
    const owned = entry.link.getAttribute("href") === entry.appliedHref;
    delete entry.link.dataset.webAssistStatus;
    delete entry.link.dataset.webAssistOriginalFaviconHref;
    delete entry.link.dataset.webAssistOriginalFaviconType;
    delete entry.link.dataset.webAssistCreatedFavicon;
    if (!owned) {
      if (entry.link.getAttribute("type") === "image/svg+xml") {
        if (entry.originalType === null) entry.link.removeAttribute("type");
        else entry.link.setAttribute("type", entry.originalType);
      }
      return;
    }
    if (entry.created) entry.link.remove();
    else {
      if (entry.originalHref === null) entry.link.removeAttribute("href");
      else entry.link.setAttribute("href", entry.originalHref);
      if (entry.link.getAttribute("type") === "image/svg+xml") {
        if (entry.originalType === null) entry.link.removeAttribute("type");
        else entry.link.setAttribute("type", entry.originalType);
      }
    }
  }
  private restore(): void {
    if (this.mode) {
      this.captureTitle();
      if (this.document.title !== this.baseTitle) this.document.title = this.baseTitle;
    }
    this.mode = undefined;
    this.appliedTitle = undefined;
    // Sites can clone/replace head nodes before the observer gets a turn.
    for (const link of this.document.querySelectorAll<HTMLLinkElement>(selector)) {
      if (link.dataset.webAssistStatus && !this.faviconEntries.some((entry) => entry.link === link))
        this.faviconEntries.push(this.captureFavicon(link));
    }
    for (const entry of this.faviconEntries) this.restoreEntry(entry);
    this.faviconEntries = [];
  }
}

const FAVICON_BLOCKED_KEY = "web-assist:status-favicon-blocked";

function rememberFaviconBlocked(document: Document): void {
  try {
    document.defaultView?.sessionStorage.setItem(FAVICON_BLOCKED_KEY, "1");
  } catch {
    // Storage may be disabled.
  }
}

/** True when a data: favicon would violate the page CSP (meta) or did so before. */
export function faviconLikelyBlocked(document: Document): boolean {
  try {
    if (document.defaultView?.sessionStorage.getItem(FAVICON_BLOCKED_KEY) === "1") return true;
  } catch {
    // Ignore storage access errors.
  }
  for (const meta of document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')) {
    const policy = meta.getAttribute("content") ?? "";
    const directive =
      policy.match(/(?:^|;)\s*img-src\s+([^;]*)/iu)?.[1] ??
      policy.match(/(?:^|;)\s*default-src\s+([^;]*)/iu)?.[1];
    if (directive !== undefined && !/(^|\s)data:/iu.test(directive)) return true;
  }
  return false;
}
