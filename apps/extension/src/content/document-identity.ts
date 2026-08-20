export interface DocumentIdentity {
  documentId: string;
  url: string;
  top: boolean;
  navigationEpoch: number;
}

export function createDocumentIdentity(
  currentWindow: Window = window,
  currentPerformance: Performance = performance,
): DocumentIdentity {
  return {
    documentId: crypto.randomUUID(),
    url: currentWindow.location.href,
    top: currentWindow === currentWindow.top,
    navigationEpoch: Math.floor(currentPerformance.timeOrigin),
  };
}
