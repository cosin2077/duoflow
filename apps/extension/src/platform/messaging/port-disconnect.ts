interface DisconnectPort {
  onDisconnect: {
    addListener(listener: () => void): void;
    removeListener(listener: () => void): void;
  };
}

/** Returns the registered listener so callers can remove it during normal cleanup.
 * Keep this function self-contained: userScripts also embeds it in MAIN world.
 */
export function onPortDisconnect(port: DisconnectPort, callback: () => void): () => void {
  const listener = () => {
    // Consume Chrome's error before any early return or application callback.
    try {
      void globalThis.chrome?.runtime?.lastError;
    } catch {
      // The extension context may already have been invalidated.
    }
    callback();
  };
  port.onDisconnect.addListener(listener);
  return listener;
}
