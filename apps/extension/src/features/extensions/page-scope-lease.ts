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

  isCurrent(identity: PageScopeIdentity, lease: PageScopeLease): boolean {
    const current = this.capture(identity);
    return (
      !lease.signal.aborted &&
      current.global === lease.global &&
      current.tab === lease.tab &&
      current.frame === lease.frame &&
      current.document === lease.document
    );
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
