import { buildTrajectoryReport } from "./analysis";
import type { TrajectorySnapshot } from "./recorder";
import { trajectoryViewerHtml } from "./viewer";

const encoder = new TextEncoder();
const MAX_EXPORT_BYTES = 512 * 1024 * 1024;
const MAX_EXPORT_FILES = 60_000;

export type TrajectoryExportFile = { path: string; content: string };

export function trajectoryExportFiles(snapshot: TrajectorySnapshot): TrajectoryExportFile[] {
  const payloadById = new Map(snapshot.payloads.map((payload) => [payload.hash, payload]));
  const report = buildTrajectoryReport(snapshot);
  const files: TrajectoryExportFile[] = [
    { path: "report.json", content: `${JSON.stringify(report, null, 2)}\n` },
    { path: "viewer.html", content: trajectoryViewerHtml() },
    { path: "manifest.json", content: `${JSON.stringify(snapshot.manifest, null, 2)}\n` },
    {
      path: "events.jsonl",
      content: `${snapshot.events.map((event) => JSON.stringify(event)).join("\n")}\n`,
    },
    { path: "summary.md", content: trajectorySummary(snapshot) },
    { path: "README.md", content: trajectoryReadme(snapshot.manifest) },
    { path: "restore.js", content: restoreSource },
  ];
  for (const payload of snapshot.payloads) {
    files.push({ path: `payloads/${payload.hash}.txt`, content: payload.text });
  }
  const referenced = collectPayloadIds(snapshot.events);
  const missing = referenced.filter((id) => !payloadById.has(id));
  if (missing.length) {
    const next = {
      ...snapshot.manifest,
      status: "incomplete",
      complete: false,
      partial: true,
      integrity: { ...snapshot.manifest.integrity, complete: false, missingPayloadIds: missing },
    };
    const manifestIndex = files.findIndex((file) => file.path === "manifest.json");
    files[manifestIndex] = { path: "manifest.json", content: `${JSON.stringify(next, null, 2)}\n` };
    const reportIndex = files.findIndex((file) => file.path === "report.json");
    const incompleteReport = {
      ...report,
      runs: report.runs.map((run) => ({ ...run, recordingComplete: false })),
    };
    files[reportIndex] = {
      path: "report.json",
      content: `${JSON.stringify(incompleteReport, null, 2)}\n`,
    };
  }
  return files;
}

function trajectoryBundleFiles(snapshots: readonly TrajectorySnapshot[]): TrajectoryExportFile[] {
  if (snapshots.length === 0) throw new Error("没有可导出的执行轨迹");
  if (snapshots.length === 1) {
    const snapshot = snapshots[0];
    if (!snapshot) throw new Error("执行轨迹快照为空");
    return trajectoryExportFiles(snapshot);
  }
  const traces = snapshots.map((snapshot, index) => {
    const segment = `${String(index + 1).padStart(3, "0")}-${snapshot.manifest.traceId.replace(/[^a-z\d_.-]/giu, "-").slice(0, 120) || "trace"}`;
    return {
      segment,
      snapshot,
      files: trajectoryExportFiles(snapshot),
    };
  });
  const files: TrajectoryExportFile[] = [
    {
      path: "manifest.json",
      content: `${JSON.stringify(
        {
          schemaVersion: 1,
          format: "web-assist-trajectory-bundle-v1",
          traceCount: traces.length,
          complete: traces.every(({ snapshot }) => snapshot.manifest.complete),
          traces: traces.map(({ segment, snapshot }) => ({
            path: `traces/${segment}/manifest.json`,
            traceId: snapshot.manifest.traceId,
            title: snapshot.manifest.title,
            status: snapshot.manifest.status,
            complete: snapshot.manifest.complete,
            conversationId: snapshot.manifest.conversationId,
          })),
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "README.md",
      content: [
        "# Web Assist conversation trajectory export",
        "",
        `This archive contains ${traces.length} trace records, a combined report.json, and a network-isolated viewer.html. Open the viewer and select report.json to inspect and compare runs or apply explicit assertions. It does not send network requests or execute recorded tools.`,
        "Review user prompts, page content, tool inputs, and business data before sharing.",
        "",
      ].join("\n"),
    },
    {
      path: "report.json",
      content: `${JSON.stringify(buildTrajectoryReport(snapshots), null, 2)}\n`,
    },
    { path: "viewer.html", content: trajectoryViewerHtml() },
    {
      path: "summary.md",
      content: [
        "# Conversation trajectory summary",
        "",
        `- Trace records: ${traces.length}`,
        `- Complete records: ${traces.filter(({ snapshot }) => snapshot.manifest.complete).length}`,
        `- Event count: ${traces.reduce((sum, { snapshot }) => sum + snapshot.events.length, 0)}`,
        "",
        ...traces.map(
          ({ segment, snapshot }) =>
            `- ${snapshot.manifest.title || "未命名任务"}: traces/${segment}/manifest.json`,
        ),
        "",
      ].join("\n"),
    },
    ...traces.flatMap(({ segment, files: traceFiles }) =>
      traceFiles.map((file) => ({ path: `traces/${segment}/${file.path}`, content: file.content })),
    ),
  ];
  return files;
}

export async function buildTrajectoryZip(
  snapshot: TrajectorySnapshot | readonly TrajectorySnapshot[],
  options: { signal?: AbortSignal } = {},
): Promise<Blob> {
  const snapshots = Array.isArray(snapshot) ? snapshot : [snapshot];
  const files = trajectoryBundleFiles(snapshots);
  if (files.length > MAX_EXPORT_FILES) throw new Error("轨迹导出文件数量超过限制");
  let totalBytes = 0;
  const prepared: Array<{ name: Uint8Array; data: Uint8Array; crc: number; offset: number }> = [];
  for (const file of files) {
    throwIfAborted(options.signal);
    const name = encoder.encode(file.path);
    const data = encoder.encode(file.content);
    totalBytes += name.byteLength * 2 + data.byteLength + 76;
    if (totalBytes > MAX_EXPORT_BYTES) throw new Error("轨迹导出超过 512 MiB 限制");
    prepared.push({ name, data, crc: crc32(data), offset: 0 });
  }

  const now = new Date();
  const dosTime =
    (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate =
    ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const chunks: BlobPart[] = [];
  let offset = 0;
  for (const file of prepared) {
    throwIfAborted(options.signal);
    const local = new Uint8Array(30 + file.name.byteLength);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, dosTime, true);
    view.setUint16(12, dosDate, true);
    view.setUint32(14, file.crc, true);
    view.setUint32(18, file.data.byteLength, true);
    view.setUint32(22, file.data.byteLength, true);
    view.setUint16(26, file.name.byteLength, true);
    local.set(file.name, 30);
    file.offset = offset;
    chunks.push(local.buffer as ArrayBuffer, file.data.slice().buffer as ArrayBuffer);
    offset += local.byteLength + file.data.byteLength;
  }

  const centralOffset = offset;
  for (const file of prepared) {
    const central = new Uint8Array(46 + file.name.byteLength);
    const view = new DataView(central.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, 0x0800, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, dosTime, true);
    view.setUint16(14, dosDate, true);
    view.setUint32(16, file.crc, true);
    view.setUint32(20, file.data.byteLength, true);
    view.setUint32(24, file.data.byteLength, true);
    view.setUint16(28, file.name.byteLength, true);
    view.setUint32(38, 0, true);
    view.setUint32(42, file.offset, true);
    central.set(file.name, 46);
    chunks.push(central.buffer as ArrayBuffer);
    offset += central.byteLength;
  }
  const centralSize = offset - centralOffset;
  const end = new Uint8Array(22);
  if (offset + end.byteLength > MAX_EXPORT_BYTES) throw new Error("轨迹导出超过 512 MiB 限制");
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, prepared.length, true);
  endView.setUint16(10, prepared.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, centralOffset, true);
  chunks.push(end);
  throwIfAborted(options.signal);
  return new Blob(chunks, { type: "application/zip" });
}

export function trajectoryFilename(title: string): string {
  const stem =
    title
      .replace(/[\\/:*?"<>|\p{Cc}]/gu, "-")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 80) || "执行轨迹";
  return `${stem}-trajectory.zip`;
}

function trajectorySummary(snapshot: TrajectorySnapshot): string {
  const counts = new Map<string, number>();
  for (const event of snapshot.events) counts.set(event.type, (counts.get(event.type) ?? 0) + 1);
  const eventRows = [...counts].sort(([left], [right]) => left.localeCompare(right));
  return [
    `# ${snapshot.manifest.title || "执行轨迹"}`,
    "",
    `- Trace: ${snapshot.manifest.traceId}`,
    `- Scope: ${snapshot.manifest.scope}`,
    `- Coverage: ${snapshot.manifest.coverage}`,
    `- Origin: ${snapshot.manifest.origin || "unknown"}`,
    `- Status: ${snapshot.manifest.status}`,
    `- Integrity complete: ${snapshot.manifest.complete}`,
    `- Task outcome: ${snapshot.manifest.taskOutcome}`,
    `- Runs: ${snapshot.manifest.runCount}`,
    `- Events: ${snapshot.events.length}`,
    `- Stored bytes: ${snapshot.manifest.bytes}`,
    "",
    "## Event counts",
    "",
    ...(eventRows.length ? eventRows.map(([type, count]) => `- ${type}: ${count}`) : ["- None"]),
    "",
    "Business success is not inferred from recording completeness.",
    "",
  ].join("\n");
}

function trajectoryReadme(manifest: TrajectorySnapshot["manifest"]): string {
  return [
    "# Web Assist trajectory export",
    "",
    "This archive may contain user prompts, page content, tool inputs, and business data. Review it before sharing.",
    "Credential fields and known configured secrets are redacted before persistence; this cannot identify every sensitive value.",
    "",
    `Trace: ${manifest.traceId}`,
    `Coverage: ${manifest.coverage}`,
    `Integrity complete: ${manifest.complete}`,
    `Task outcome: ${manifest.taskOutcome}`,
    "",
    "Open viewer.html locally, then select report.json to inspect and compare runs or apply explicit assertions. The viewer does not send network requests or execute recorded tools.",
    "For the original event stream, read events.jsonl and payloads/*.txt; restore.js resolves their payload references.",
    "",
  ].join("\n");
}

function collectPayloadIds(events: TrajectorySnapshot["events"]): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    const record = value as Record<string, unknown>;
    for (const key of ["$chunks", "$jsonChunks"]) {
      if (Array.isArray(record[key]))
        for (const id of record[key]) if (typeof id === "string") ids.add(id);
    }
    for (const [key, child] of Object.entries(record)) {
      if (key !== "$chunks" && key !== "$jsonChunks") visit(child);
    }
  };
  for (const event of events) visit(event.data);
  return [...ids];
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (-(crc & 1) & 0xedb88320);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const restoreSource = `export async function restoreTrajectory(eventsJsonl, payloads) {
  const map = payloads instanceof Map ? payloads : new Map(Object.entries(payloads || {}));
  const events = String(eventsJsonl).split(/\\r?\\n/).filter(Boolean).map((line) => JSON.parse(line));
  const join = (ids) => ids.map((id) => map.get(id) ?? "[MISSING:" + id + "]").join("");
  const visit = (value) => {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value.$chunks)) return join(value.$chunks);
    if (Array.isArray(value.$jsonChunks)) return JSON.parse(join(value.$jsonChunks));
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child)]));
  };
  return events.map((event) => ({ ...event, data: visit(event.data) }));
}\n`;
