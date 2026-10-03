import type { RemoteTaskStatus } from "../remote-control/model.js";

const REMOTE_STATUSES: readonly RemoteTaskStatus[] = [
  "queued",
  "claimed",
  "opening",
  "dispatched",
  "running",
  "cancel_requested",
  "uncertain",
  "completed",
  "failed",
  "cancelled",
];

interface HttpMetric {
  count: number;
  durationSeconds: number;
}

export interface MetricsSnapshot {
  readonly remoteTaskCounts: Readonly<Partial<Record<RemoteTaskStatus, number>>>;
  readonly onlineClients: number;
  readonly activeLongPolls: number;
  readonly storageUsageBytes: number;
  readonly diskAvailableBytes: number;
}

function label(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

export class MetricsRegistry {
  readonly #http = new Map<string, HttpMetric>();

  observeHttp(method: string, route: string, statusCode: number, durationMs: number): void {
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    const key = `${method.toUpperCase()}\0${route}\0${statusClass}`;
    const metric = this.#http.get(key) ?? { count: 0, durationSeconds: 0 };
    metric.count += 1;
    metric.durationSeconds += Math.max(0, durationMs) / 1000;
    this.#http.set(key, metric);
  }

  render(snapshot: MetricsSnapshot): string {
    const lines = [
      "# HELP web_assist_http_requests_total HTTP requests by method, route and status class.",
      "# TYPE web_assist_http_requests_total counter",
    ];
    const entries = [...this.#http.entries()].sort(([left], [right]) => left.localeCompare(right));
    for (const [key, metric] of entries) {
      const [method = "UNKNOWN", route = "unknown", statusClass = "unknown"] = key.split("\0");
      const labels = `method="${label(method)}",route="${label(route)}",status_class="${label(statusClass)}"`;
      lines.push(`web_assist_http_requests_total{${labels}} ${metric.count}`);
    }
    lines.push(
      "# HELP web_assist_http_request_duration_seconds_sum Total HTTP request duration.",
      "# TYPE web_assist_http_request_duration_seconds_sum counter",
    );
    for (const [key, metric] of entries) {
      const [method = "UNKNOWN", route = "unknown", statusClass = "unknown"] = key.split("\0");
      const labels = `method="${label(method)}",route="${label(route)}",status_class="${label(statusClass)}"`;
      lines.push(
        `web_assist_http_request_duration_seconds_sum{${labels}} ${metric.durationSeconds.toFixed(6)}`,
      );
    }
    lines.push(
      "# HELP web_assist_remote_tasks Remote Control tasks by state.",
      "# TYPE web_assist_remote_tasks gauge",
    );
    for (const status of REMOTE_STATUSES) {
      lines.push(
        `web_assist_remote_tasks{status="${status}"} ${snapshot.remoteTaskCounts[status] ?? 0}`,
      );
    }
    lines.push(
      "# TYPE web_assist_remote_clients_online gauge",
      `web_assist_remote_clients_online ${snapshot.onlineClients}`,
      "# TYPE web_assist_remote_long_polls_active gauge",
      `web_assist_remote_long_polls_active ${snapshot.activeLongPolls}`,
      "# TYPE web_assist_storage_usage_bytes gauge",
      `web_assist_storage_usage_bytes ${snapshot.storageUsageBytes}`,
      "# TYPE web_assist_disk_available_bytes gauge",
      `web_assist_disk_available_bytes ${snapshot.diskAvailableBytes}`,
    );
    return `${lines.join("\n")}\n`;
  }
}
