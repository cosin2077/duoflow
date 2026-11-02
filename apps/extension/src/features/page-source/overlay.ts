import {
  domainError,
  type PageSourceOverlay,
  PageSourceOverlaySchema,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { classifyChromeTarget } from "../browser-control/controller";

export interface PageSourceOverlayGateway {
  insertCSS(tabId: number, css: string): Promise<void>;
  removeCSS(tabId: number, css: string): Promise<void>;
  executeUserScript(tabId: number, code: string): Promise<void>;
  registerUserScript(id: string, matches: string[], code: string): Promise<void>;
  unregisterUserScript(id: string): Promise<void>;
  userScriptsAvailable(): Promise<boolean>;
  currentTarget(tabId: number): Promise<{ documentId: string; url: string }>;
  now(): number;
}

export interface ApplyPageSourceOverlayInput {
  tabId: number;
  documentId: string;
  url: string;
  kind: "css" | "javascript";
  code: string;
  persistent: boolean;
  urlPattern?: string;
}

function matchesPattern(pattern: string, url: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, "u").test(url);
}

function assertOverlayTarget(url: string): URL {
  const targetClass = classifyChromeTarget(url);
  if (targetClass === "protected" || targetClass === "extension") {
    throw domainError("PROTECTED_TARGET", "Chrome does not allow overlays on this target");
  }
  try {
    return new URL(url);
  } catch {
    throw domainError("INVALID_MESSAGE", "Overlay target URL is invalid");
  }
}

export class PageSourceOverlayService {
  private generation = 0;
  private readonly replayQueues = new Map<number, Promise<void>>();

  constructor(
    private readonly database: WebAssistDatabase,
    private readonly gateway: PageSourceOverlayGateway,
    private readonly authorizeJavaScript: () => Promise<void>,
  ) {}

  async apply(input: ApplyPageSourceOverlayInput): Promise<PageSourceOverlay> {
    const generation = this.generation;
    const url = assertOverlayTarget(input.url);
    if (input.kind === "javascript") await this.authorizeJavaScript();
    const origin = url.origin;
    const urlPattern = input.urlPattern ?? `${origin}/*`;
    if (!urlPattern.startsWith(`${origin}/`) || !matchesPattern(urlPattern, input.url)) {
      throw domainError(
        "PERMISSION_DENIED",
        "Persistent overlay pattern must match the target origin",
      );
    }
    const now = this.gateway.now();
    const id = `overlay_${crypto.randomUUID()}`;
    let userScriptId: string | undefined;
    let applied = false;
    try {
      if (input.kind === "css") {
        await this.gateway.insertCSS(input.tabId, input.code);
        applied = true;
      } else {
        if (!(await this.gateway.userScriptsAvailable())) {
          throw domainError(
            "INVALID_CONFIGURATION",
            "Chrome User Scripts must be enabled for JavaScript overlays",
          );
        }
        await this.gateway.executeUserScript(input.tabId, input.code);
        // The code has already run in the page, so mark it applied before anything else can throw:
        // a later parse or write failure must not skip the audit record for an executed script.
        applied = true;
        if (input.persistent) {
          userScriptId = `web-assist-overlay-${crypto.randomUUID()}`;
          await this.gateway.registerUserScript(userScriptId, [urlPattern], input.code);
        }
      }
      if (generation !== this.generation) {
        throw domainError("PERMISSION_DENIED", "Page Source permission was revoked");
      }
      const overlay = PageSourceOverlaySchema.parse({
        id,
        tabId: input.tabId,
        documentId: input.documentId,
        origin,
        urlPattern,
        kind: input.kind,
        code: input.code,
        persistent: input.persistent,
        enabled: true,
        // Every execution is recorded, persistent or not: a non-persistent script has no userScriptId
        // to revoke, but the application row is the only trace that the code ran in this document.
        applications: [
          ...(input.kind === "css" || !input.persistent
            ? [{ tabId: input.tabId, documentId: input.documentId }]
            : []),
        ],
        ...(userScriptId === undefined ? {} : { userScriptId }),
        createdAt: now,
        updatedAt: now,
      });
      await this.database.pageSourceOverlays.put(overlay);
      if (generation !== this.generation) {
        await this.database.pageSourceOverlays.delete(id);
        throw domainError("PERMISSION_DENIED", "Page Source permission was revoked");
      }
      return overlay;
    } catch (error) {
      if (applied) await this.rollback(input, userScriptId);
      throw error;
    }
  }

  async revokeAll(kind?: PageSourceOverlay["kind"]): Promise<void> {
    this.generation += 1;
    const overlays = await this.list();
    const results = await Promise.allSettled(
      overlays
        .filter((overlay) => overlay.enabled && (kind === undefined || overlay.kind === kind))
        .map(async (overlay) => {
          if (overlay.kind === "css") {
            await this.removeCssApplications(overlay);
          }
          if (overlay.userScriptId) {
            await this.gateway.unregisterUserScript(overlay.userScriptId);
          }
          await this.database.pageSourceOverlays.put(
            PageSourceOverlaySchema.parse({
              ...overlay,
              enabled: false,
              applications: [],
              updatedAt: this.gateway.now(),
            }),
          );
        }),
    );
    if (results.some((result) => result.status === "rejected")) {
      throw domainError("INTERNAL", "Some page overlays could not be revoked; retry cleanup", true);
    }
  }

  async remove(id: string): Promise<boolean> {
    const overlay = await this.database.pageSourceOverlays.get(id);
    if (!overlay) return false;
    if (overlay.kind === "css" && overlay.enabled) {
      await this.removeCssApplications(overlay);
    }
    if (overlay.userScriptId) {
      await this.gateway.unregisterUserScript(overlay.userScriptId);
    }
    await this.database.pageSourceOverlays.delete(id);
    return true;
  }

  async list(input: { tabId?: number; origin?: string } = {}): Promise<PageSourceOverlay[]> {
    const overlays = await this.database.pageSourceOverlays.toArray();
    return overlays
      .filter(
        ({ tabId, applications }) =>
          input.tabId === undefined ||
          tabId === input.tabId ||
          applications.some((application) => application.tabId === input.tabId),
      )
      .filter(({ origin }) => input.origin === undefined || origin === input.origin)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .map((overlay) => PageSourceOverlaySchema.parse(overlay));
  }

  async releaseTab(tabId: number): Promise<void> {
    await this.database.transaction("rw", this.database.pageSourceOverlays, async () => {
      const overlays = await this.database.pageSourceOverlays.toArray();
      await Promise.all(
        overlays
          .filter(({ applications }) =>
            applications.some((application) => application.tabId === tabId),
          )
          .map((overlay) =>
            this.database.pageSourceOverlays.put(
              PageSourceOverlaySchema.parse({
                ...overlay,
                applications: overlay.applications.filter(
                  (application) => application.tabId !== tabId,
                ),
                updatedAt: this.gateway.now(),
              }),
            ),
          ),
      );
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<PageSourceOverlay> {
    const generation = this.generation;
    const current = await this.database.pageSourceOverlays.get(id);
    if (!current) throw domainError("NOT_FOUND", "Page source overlay not found");
    if (current.enabled === enabled) return PageSourceOverlaySchema.parse(current);
    let currentDocument: { documentId: string; url: string } | undefined;
    if (current.kind === "css") {
      if (enabled) {
        currentDocument = await this.gateway.currentTarget(current.tabId);
        const url = assertOverlayTarget(currentDocument.url);
        const sameOrigin = url.origin === current.origin;
        const boundDocument =
          current.persistent || currentDocument.documentId === current.documentId;
        if (
          !sameOrigin ||
          !boundDocument ||
          !matchesPattern(current.urlPattern, currentDocument.url)
        ) {
          throw domainError(
            "STALE_TARGET",
            "The Tab navigated outside the overlay's bound document or URL pattern",
          );
        }
        await this.gateway.insertCSS(current.tabId, current.code);
        if (generation !== this.generation) {
          await this.gateway.removeCSS(current.tabId, current.code).catch(() => undefined);
          throw domainError("PERMISSION_DENIED", "Page Source permission was revoked");
        }
      } else {
        await this.removeCssApplications(current);
      }
    } else if (current.userScriptId) {
      if (enabled) {
        await this.authorizeJavaScript();
        if (!(await this.gateway.userScriptsAvailable())) {
          throw domainError(
            "INVALID_CONFIGURATION",
            "Chrome User Scripts must be enabled for JavaScript overlays",
          );
        }
        await this.gateway.registerUserScript(
          current.userScriptId,
          [current.urlPattern],
          current.code,
        );
      } else {
        await this.gateway.unregisterUserScript(current.userScriptId);
      }
    }
    const next = PageSourceOverlaySchema.parse({
      ...current,
      enabled,
      applications:
        current.kind === "css"
          ? enabled && currentDocument
            ? [{ tabId: current.tabId, documentId: currentDocument.documentId }]
            : []
          : current.applications,
      ...(currentDocument === undefined
        ? {}
        : {
            documentId: currentDocument.documentId,
          }),
      updatedAt: this.gateway.now(),
    });
    await this.database.pageSourceOverlays.put(next);
    if (generation !== this.generation) {
      if (next.kind === "css" && enabled) {
        await this.gateway.removeCSS(next.tabId, next.code).catch(() => undefined);
      }
      await this.database.pageSourceOverlays.put(
        PageSourceOverlaySchema.parse({
          ...next,
          enabled: false,
          applications: [],
          updatedAt: this.gateway.now(),
        }),
      );
      throw domainError("PERMISSION_DENIED", "Page Source permission was revoked");
    }
    return next;
  }

  async replay(tabId: number, documentId: string, url: string): Promise<PageSourceOverlay[]> {
    const previous = this.replayQueues.get(tabId) ?? Promise.resolve();
    const replay = previous
      .catch(() => undefined)
      .then(() => this.replayNow(tabId, documentId, url));
    const queued = replay.then(
      () => undefined,
      () => undefined,
    );
    this.replayQueues.set(tabId, queued);
    try {
      return await replay;
    } finally {
      if (this.replayQueues.get(tabId) === queued) this.replayQueues.delete(tabId);
    }
  }

  private async replayNow(
    tabId: number,
    documentId: string,
    url: string,
  ): Promise<PageSourceOverlay[]> {
    const generation = this.generation;
    assertOverlayTarget(url);
    await this.database.transaction("rw", this.database.pageSourceOverlays, async () => {
      const overlays = await this.database.pageSourceOverlays.toArray();
      await Promise.all(
        overlays
          .filter(({ applications }) =>
            applications.some(
              (application) => application.tabId === tabId && application.documentId !== documentId,
            ),
          )
          .map((overlay) =>
            this.database.pageSourceOverlays.put(
              PageSourceOverlaySchema.parse({
                ...overlay,
                applications: overlay.applications.filter(
                  (application) => application.tabId !== tabId,
                ),
                updatedAt: this.gateway.now(),
              }),
            ),
          ),
      );
    });
    if (generation !== this.generation) return [];
    const overlays = (await this.list()).filter(
      (overlay) =>
        overlay.persistent &&
        overlay.enabled &&
        overlay.kind === "css" &&
        matchesPattern(overlay.urlPattern, url),
    );
    const applied: PageSourceOverlay[] = [];
    for (const overlay of overlays) {
      if (
        overlay.applications.some(
          (application) => application.tabId === tabId && application.documentId === documentId,
        )
      ) {
        applied.push(overlay);
        continue;
      }
      await this.gateway.insertCSS(tabId, overlay.code);
      if (generation !== this.generation) {
        await this.gateway.removeCSS(tabId, overlay.code).catch(() => undefined);
        break;
      }
      let next: PageSourceOverlay;
      try {
        next = await this.database.transaction("rw", this.database.pageSourceOverlays, async () => {
          const latest = await this.database.pageSourceOverlays.get(overlay.id);
          if (!latest?.enabled || generation !== this.generation) {
            throw domainError("PERMISSION_DENIED", "Page Source permission was revoked");
          }
          const updated = PageSourceOverlaySchema.parse({
            ...latest,
            applications: [
              ...latest.applications.filter((application) => application.tabId !== tabId),
              { tabId, documentId },
            ],
            updatedAt: this.gateway.now(),
          });
          await this.database.pageSourceOverlays.put(updated);
          return updated;
        });
      } catch (error) {
        await this.gateway.removeCSS(tabId, overlay.code).catch(() => undefined);
        if (generation !== this.generation) break;
        throw error;
      }
      if (generation !== this.generation) {
        await this.gateway.removeCSS(tabId, overlay.code).catch(() => undefined);
        await this.database.pageSourceOverlays.put(
          PageSourceOverlaySchema.parse({
            ...next,
            enabled: false,
            applications: [],
            updatedAt: this.gateway.now(),
          }),
        );
        break;
      }
      applied.push(next);
    }
    return applied;
  }

  private async removeCssApplications(overlay: PageSourceOverlay): Promise<void> {
    const results = await Promise.allSettled(
      [...new Set(overlay.applications.map(({ tabId }) => tabId))].map((tabId) =>
        this.gateway.removeCSS(tabId, overlay.code),
      ),
    );
    if (results.some((result) => result.status === "rejected")) {
      throw domainError(
        "INTERNAL",
        "The page stylesheet could not be removed; retry cleanup",
        true,
      );
    }
  }

  private async rollback(
    input: ApplyPageSourceOverlayInput,
    userScriptId: string | undefined,
  ): Promise<void> {
    if (input.kind === "css") {
      await this.gateway.removeCSS(input.tabId, input.code).catch(() => undefined);
    }
    if (userScriptId) {
      await this.gateway.unregisterUserScript(userScriptId).catch(() => undefined);
    }
  }
}
