export interface CdpTarget {
  tabId?: number;
  sessionId?: string;
}

export type CdpDetachListener = (source: CdpTarget, reason: string) => void;
export type CdpDebuggerEventListener = (
  source: CdpTarget,
  method: string,
  params?: unknown,
) => void;

export interface CdpDebuggerAdapter {
  attach(target: CdpTarget): Promise<void>;
  detach(target: CdpTarget): Promise<void>;
  sendCommand(
    target: CdpTarget,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown>;
  addDetachListener(listener: CdpDetachListener): void;
  removeDetachListener(listener: CdpDetachListener): void;
  addEventListener(listener: CdpDebuggerEventListener): void;
  removeEventListener(listener: CdpDebuggerEventListener): void;
}

export class ChromeDebuggerAdapter implements CdpDebuggerAdapter {
  private readonly detachListeners = new Map<CdpDetachListener, CdpDetachListener>();
  private readonly eventListeners = new Map<
    CdpDebuggerEventListener,
    (source: chrome.debugger.Debuggee, method: string, params?: object) => void
  >();

  async attach(target: CdpTarget): Promise<void> {
    try {
      await chrome.debugger.attach(target, "1.3");
    } catch (attachmentError) {
      // Chrome can retain our debugger session after the MV3 Worker stops.
      // sendCommand succeeds only for this extension's own attached session.
      try {
        await chrome.debugger.sendCommand(target, "Page.getLayoutMetrics");
      } catch {
        throw attachmentError;
      }
    }
  }

  async detach(target: CdpTarget): Promise<void> {
    await chrome.debugger.detach(target);
  }

  async sendCommand(
    target: CdpTarget,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    return chrome.debugger.sendCommand(target, method, params);
  }

  addDetachListener(listener: CdpDetachListener): void {
    const wrapped: CdpDetachListener = (source, reason) => listener(source, reason);
    this.detachListeners.set(listener, wrapped);
    chrome.debugger.onDetach.addListener(wrapped);
  }

  removeDetachListener(listener: CdpDetachListener): void {
    const wrapped = this.detachListeners.get(listener);
    if (wrapped) chrome.debugger.onDetach.removeListener(wrapped);
    this.detachListeners.delete(listener);
  }

  addEventListener(listener: CdpDebuggerEventListener): void {
    const wrapped = (source: chrome.debugger.Debuggee, method: string, params?: object) =>
      listener(source, method, params);
    this.eventListeners.set(listener, wrapped);
    chrome.debugger.onEvent.addListener(wrapped);
  }

  removeEventListener(listener: CdpDebuggerEventListener): void {
    const wrapped = this.eventListeners.get(listener);
    if (wrapped) chrome.debugger.onEvent.removeListener(wrapped);
    this.eventListeners.delete(listener);
  }
}
