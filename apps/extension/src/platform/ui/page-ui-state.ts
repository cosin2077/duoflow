/** Document memory only: SPA navigation and shell remounts must not undo dismissal. */
export class PageUiState {
  private dismissed = false;
  private readonly listeners = new Set<() => void>();

  readonly snapshot = (): boolean => this.dismissed;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  dismiss(): void {
    if (this.dismissed) return;
    this.dismissed = true;
    for (const listener of this.listeners) listener();
  }
}

const documents = new WeakMap<Document, PageUiState>();
export function pageUiStateFor(document: Document): PageUiState {
  let state = documents.get(document);
  if (!state) {
    state = new PageUiState();
    documents.set(document, state);
  }
  return state;
}
