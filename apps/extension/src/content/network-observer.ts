const SENSITIVE_PARAMETER =
  /(?:api[_-]?key|(?:access[_-]?)?token|auth(?:orization)?|cookie|credential|password|secret|session)/i;

export interface NetworkObservation {
  url: string;
  initiatorType: string;
  startTime: number;
  duration: number;
  transferSize: number;
}

export function redactNetworkUrl(input: string): string {
  try {
    const url = new URL(input);
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_PARAMETER.test(key)) url.searchParams.set(key, "[redacted]");
    }
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return "[invalid-url]";
  }
}

export class NetworkObserver {
  constructor(private readonly performance: Performance) {}

  snapshot(): NetworkObservation[] {
    return this.performance
      .getEntriesByType("resource")
      .slice(-200)
      .map((entry) => {
        const resource = entry as PerformanceResourceTiming;
        return {
          url: redactNetworkUrl(resource.name),
          initiatorType: resource.initiatorType || "other",
          startTime: Math.round(resource.startTime),
          duration: Math.round(resource.duration),
          transferSize: Number.isFinite(resource.transferSize) ? resource.transferSize : 0,
        };
      });
  }
}
