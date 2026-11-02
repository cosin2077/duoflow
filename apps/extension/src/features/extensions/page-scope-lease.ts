export interface PageScopeIdentity {
  tabId: number;
  frameId: number;
  documentId: string;
}

export interface PageScopeLease {
  global: number;
  tab: number;
  frame: number;
  document: number;
  signal: AbortSignal;
}

function tabKey(tabId: number): string {
  return String(tabId);
}

function frameKey(tabId: number, frameId: number): string {
  return `${tabId}\u0000${frameId}`;
}

function documentKey(identity: PageScopeIdentity): string {
  return `${identity.tabId}\u0000${identity.frameId}\u0000${identity.documentId}`;
}

export class PageScopeRevocations {
  private globalEpoch = 0;
  private globalController = new AbortController();
  private readonly tabEpochs = new Map<string, number>();
  private readonly frameEpochs = new Map<string, number>();
  private readonly documentEpochs = new Map<string, number>();
  private readonly tabControllers = new Map<string, AbortController>();
  private readonly frameControllers = new Map<string, AbortController>();
  private readonly documentControllers = new Map<string, AbortController>();

  capture(identity: PageScopeIdentity): PageScopeLease {
    const tab = tabKey(identity.tabId);
    const frame = frameKey(identity.tabId, identity.frameId);
    const document = documentKey(identity);
    return {
      global: this.globalEpoch,
      tab: this.tabEpochs.get(tab) ?? 0,
      frame: this.frameEpochs.get(frame) ?? 0,
      document: this.documentEpochs.get(document) ?? 0,
      signal: AbortSignal.any([
        this.globalController.signal,
        this.controller(this.tabControllers, tab).signal,
        this.controller(this.frameControllers, frame).signal,
        this.controller(this.documentControllers, document).signal,
      ]),
    };
  }

  /**
   * Read-only liveness check. It must not go through capture(): that allocates an
   * AbortController per scope, and a long-lived worker would accumulate one
   * document entry per navigation until the whole tab was revoked.
   */
  isCurrent(identity: PageScopeIdentity, lease: PageScopeLease): boolean {
    return (
      !lease.signal.aborted &&
      this.globalEpoch === lease.global &&
      (this.tabEpochs.get(tabKey(identity.tabId)) ?? 0) === lease.tab &&
      (this.frameEpochs.get(frameKey(identity.tabId, identity.frameId)) ?? 0) === lease.frame &&
      (this.documentEpochs.get(documentKey(identity)) ?? 0) === lease.document
    );
  }

  /**
   * Forgets epoch/controller entries for every other document of the same
   * tab+frame. Called when a registration takes over a frame, so a reloading
   * page does not leave one dead document entry per navigation behind.
   */
  pruneDocuments(tabId: number, frameId: number, keepDocumentId: string): void {
    const prefix = `${frameKey(tabId, frameId)}\u0000`;
    const keep = `${prefix}${keepDocumentId}`;
    for (const map of [this.documentEpochs, this.documentControllers]) {
      for (const [key, value] of map) {
        // Other states of this frame are garbage, but the running document keeps
        // its epoch: dropping it would make an already-revoked lease current.
        if (!key.startsWith(prefix) || key === keep) continue;
        if (value instanceof AbortController) {
          value.abort(new DOMException("Page capability revoked", "AbortError"));
        }
        map.delete(key);
      }
    }
  }

  revoke(scope: { tabId?: number; frameId?: number; documentId?: string }): void {
    if (scope.tabId === undefined) {
      this.globalEpoch += 1;
      this.globalController.abort(new DOMException("Page capability revoked", "AbortError"));
      this.globalController = new AbortController();
      this.clearAllScopes();
      return;
    }
    if (scope.frameId === undefined) {
      const key = tabKey(scope.tabId);
      this.increment(this.tabEpochs, key);
      this.abort(this.tabControllers, key);
      this.clearDescendants(`${key}\u0000`, [
        this.frameEpochs,
        this.documentEpochs,
        this.frameControllers,
        this.documentControllers,
      ]);
      return;
    }
    if (scope.documentId === undefined) {
      const key = frameKey(scope.tabId, scope.frameId);
      this.increment(this.frameEpochs, key);
      this.abort(this.frameControllers, key);
      this.clearDescendants(`${key}\u0000`, [this.documentEpochs, this.documentControllers]);
      return;
    }
    const key = documentKey({
      tabId: scope.tabId,
      frameId: scope.frameId,
      documentId: scope.documentId,
    });
    this.increment(this.documentEpochs, key);
    this.abort(this.documentControllers, key);
  }

  private controller(controllers: Map<string, AbortController>, key: string): AbortController {
    const current = controllers.get(key);
    if (current !== undefined) return current;
    const controller = new AbortController();
    controllers.set(key, controller);
    return controller;
  }

  private abort(controllers: Map<string, AbortController>, key: string): void {
    controllers.get(key)?.abort(new DOMException("Page capability revoked", "AbortError"));
    controllers.delete(key);
  }

  private increment(epochs: Map<string, number>, key: string): void {
    epochs.set(key, (epochs.get(key) ?? 0) + 1);
  }

  private clearAllScopes(): void {
    for (const controllers of [
      this.tabControllers,
      this.frameControllers,
      this.documentControllers,
    ]) {
      for (const controller of controllers.values()) {
        controller.abort(new DOMException("Page capability revoked", "AbortError"));
      }
      controllers.clear();
    }
    this.tabEpochs.clear();
    this.frameEpochs.clear();
    this.documentEpochs.clear();
  }

  private clearDescendants(
    prefix: string,
    maps: ReadonlyArray<Map<string, number> | Map<string, AbortController>>,
  ): void {
    for (const map of maps) {
      for (const [key, value] of map) {
        if (!key.startsWith(prefix)) continue;
        if (value instanceof AbortController) {
          value.abort(new DOMException("Page capability revoked", "AbortError"));
        }
        map.delete(key);
      }
    }
  }
}
