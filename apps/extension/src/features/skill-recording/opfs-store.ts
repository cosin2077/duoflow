import type { DomSetSnapshot, PointerTraceEvent, RecordingVideoSegment } from "./types";

const OPFS_ROOT_DIR = "duoflow-recordings";
const MAX_RETAINED_BUNDLES = 15;

export interface RecordingBundleManifest {
  schemaVersion: 4;
  recordingId: string;
  conversationId: string;
  origin: string;
  pageUrl: string;
  goal: string;
  startedAt: number;
  stoppedAt?: number;
  durationMs: number;
  videoMode: "tab_capture" | "fallback_frames" | "dom_only";
  segments: RecordingVideoSegment[];
  fallbackFrames: Array<{ t: number; fileName: string; width?: number; height?: number }>;
  pointerEventCount: number;
  domSnapshotCount: number;
}

export interface StoredBlueprint {
  recordingId: string;
  mode: "skill" | "continue";
  createdAt: number;
  usedVision: boolean;
  frameCount: number;
  zoomRounds: number;
  blueprintMarkdown: string;
}

export interface OpfsRecordingStore {
  readonly kind: "opfs" | "memory";
  bundlePath(recordingId: string): string;
  writeManifest(recordingId: string, manifest: RecordingBundleManifest): Promise<void>;
  readManifest(recordingId: string): Promise<RecordingBundleManifest | null>;
  writeSegment(recordingId: string, fileName: string, blob: Blob): Promise<number>;
  readSegment(recordingId: string, fileName: string): Promise<Blob | null>;
  writeFallbackFrame(recordingId: string, fileName: string, dataUrl: string): Promise<void>;
  readFallbackFrame(recordingId: string, fileName: string): Promise<string | null>;
  appendPointerTrace(recordingId: string, events: readonly PointerTraceEvent[]): Promise<void>;
  readPointerTrace(recordingId: string): Promise<PointerTraceEvent[]>;
  appendDomSnapshot(recordingId: string, snapshot: DomSetSnapshot): Promise<void>;
  readDomSnapshots(recordingId: string): Promise<DomSetSnapshot[]>;
  writeBlueprint(recordingId: string, blueprint: StoredBlueprint): Promise<void>;
  readBlueprint(recordingId: string): Promise<StoredBlueprint | null>;
  deleteRecording(recordingId: string): Promise<void>;
  pruneOldRecordings(maxKeep?: number): Promise<void>;
}

function sanitizeId(recordingId: string): string {
  return recordingId.replace(/[^a-zA-Z0-9_-]/gu, "_").slice(0, 120) || "recording";
}

function parseJsonLines<T>(text: string): T[] {
  const out: T[] = [];
  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as T);
    } catch {
      // Skip malformed partial lines safely.
    }
  }
  return out;
}

function hasOpfsSupport(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function";
}

/**
 * Memory-backed fallback used in unit tests or environments without OPFS.
 */
export function createMemoryRecordingStore(): OpfsRecordingStore {
  const manifests = new Map<string, RecordingBundleManifest>();
  const segments = new Map<string, Map<string, Blob>>();
  const fallbackFrames = new Map<string, Map<string, string>>();
  const traces = new Map<string, PointerTraceEvent[]>();
  const snapshots = new Map<string, DomSetSnapshot[]>();
  const blueprints = new Map<string, StoredBlueprint>();
  const order: string[] = [];

  const touch = (id: string) => {
    const idx = order.indexOf(id);
    if (idx >= 0) order.splice(idx, 1);
    order.push(id);
  };

  return {
    kind: "memory",
    bundlePath(recordingId) {
      return `opfs://${OPFS_ROOT_DIR}/${sanitizeId(recordingId)}`;
    },
    async writeManifest(recordingId, manifest) {
      const id = sanitizeId(recordingId);
      touch(id);
      manifests.set(id, structuredClone(manifest));
    },
    async readManifest(recordingId) {
      const m = manifests.get(sanitizeId(recordingId));
      return m ? structuredClone(m) : null;
    },
    async writeSegment(recordingId, fileName, blob) {
      const id = sanitizeId(recordingId);
      touch(id);
      let map = segments.get(id);
      if (!map) {
        map = new Map();
        segments.set(id, map);
      }
      map.set(fileName, blob);
      return blob.size;
    },
    async readSegment(recordingId, fileName) {
      return segments.get(sanitizeId(recordingId))?.get(fileName) ?? null;
    },
    async writeFallbackFrame(recordingId, fileName, dataUrl) {
      const id = sanitizeId(recordingId);
      touch(id);
      let map = fallbackFrames.get(id);
      if (!map) {
        map = new Map();
        fallbackFrames.set(id, map);
      }
      map.set(fileName, dataUrl);
    },
    async readFallbackFrame(recordingId, fileName) {
      return fallbackFrames.get(sanitizeId(recordingId))?.get(fileName) ?? null;
    },
    async appendPointerTrace(recordingId, events) {
      if (events.length === 0) return;
      const id = sanitizeId(recordingId);
      touch(id);
      let list = traces.get(id);
      if (!list) {
        list = [];
        traces.set(id, list);
      }
      for (const event of events) list.push(structuredClone(event));
    },
    async readPointerTrace(recordingId) {
      return structuredClone(traces.get(sanitizeId(recordingId)) ?? []);
    },
    async appendDomSnapshot(recordingId, snapshot) {
      const id = sanitizeId(recordingId);
      touch(id);
      let list = snapshots.get(id);
      if (!list) {
        list = [];
        snapshots.set(id, list);
      }
      list.push(structuredClone(snapshot));
    },
    async readDomSnapshots(recordingId) {
      return structuredClone(snapshots.get(sanitizeId(recordingId)) ?? []);
    },
    async writeBlueprint(recordingId, blueprint) {
      const id = sanitizeId(recordingId);
      touch(id);
      blueprints.set(id, structuredClone(blueprint));
    },
    async readBlueprint(recordingId) {
      const b = blueprints.get(sanitizeId(recordingId));
      return b ? structuredClone(b) : null;
    },
    async deleteRecording(recordingId) {
      const id = sanitizeId(recordingId);
      manifests.delete(id);
      segments.delete(id);
      fallbackFrames.delete(id);
      traces.delete(id);
      snapshots.delete(id);
      blueprints.delete(id);
      const idx = order.indexOf(id);
      if (idx >= 0) order.splice(idx, 1);
    },
    async pruneOldRecordings(maxKeep = MAX_RETAINED_BUNDLES) {
      while (order.length > maxKeep) {
        const oldest = order.shift();
        if (oldest) await this.deleteRecording(oldest);
      }
    },
  };
}

/**
 * OPFS-backed Recording Bundle store shared between the Service Worker and Offscreen Document
 * (both share the same extension origin OPFS root).
 */
export function createOpfsRecordingStore(): OpfsRecordingStore {
  if (!hasOpfsSupport()) {
    return createMemoryRecordingStore();
  }

  // Serialize file appends per recordingId so concurrent batches never interleave or race.
  const writeLocks = new Map<string, Promise<void>>();
  const withLock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const prev = writeLocks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    writeLocks.set(key, tail);
    try {
      return await next;
    } finally {
      if (writeLocks.get(key) === tail) {
        writeLocks.delete(key);
      }
    }
  };

  async function getRootDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
    try {
      const root = await navigator.storage.getDirectory();
      return await root.getDirectoryHandle(OPFS_ROOT_DIR, { create });
    } catch {
      return null;
    }
  }

  async function getBundleDir(
    recordingId: string,
    create: boolean,
  ): Promise<FileSystemDirectoryHandle | null> {
    const root = await getRootDir(create);
    if (!root) return null;
    try {
      return await root.getDirectoryHandle(sanitizeId(recordingId), { create });
    } catch {
      return null;
    }
  }

  async function getSubDir(
    bundleDir: FileSystemDirectoryHandle,
    name: string,
    create: boolean,
  ): Promise<FileSystemDirectoryHandle | null> {
    try {
      return await bundleDir.getDirectoryHandle(name, { create });
    } catch {
      return null;
    }
  }

  async function writeTextFile(
    dir: FileSystemDirectoryHandle,
    name: string,
    content: string,
  ): Promise<void> {
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(content);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }

  async function appendTextFile(
    dir: FileSystemDirectoryHandle,
    name: string,
    chunk: string,
  ): Promise<void> {
    const handle = await dir.getFileHandle(name, { create: true });
    const existing = await handle.getFile();
    const writable = await handle.createWritable({ keepExistingData: true });
    try {
      await writable.seek(existing.size);
      await writable.write(chunk);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }

  async function readTextFile(
    dir: FileSystemDirectoryHandle,
    name: string,
  ): Promise<string | null> {
    try {
      const handle = await dir.getFileHandle(name, { create: false });
      const file = await handle.getFile();
      return await file.text();
    } catch {
      return null;
    }
  }

  return {
    kind: "opfs",
    bundlePath(recordingId) {
      return `opfs://${OPFS_ROOT_DIR}/${sanitizeId(recordingId)}`;
    },
    async writeManifest(recordingId, manifest) {
      const id = sanitizeId(recordingId);
      await withLock(`${id}:manifest`, async () => {
        const dir = await getBundleDir(id, true);
        if (!dir) return;
        await writeTextFile(dir, "manifest.json", JSON.stringify(manifest, null, 2));
      });
    },
    async readManifest(recordingId) {
      const dir = await getBundleDir(recordingId, false);
      if (!dir) return null;
      const text = await readTextFile(dir, "manifest.json");
      if (!text) return null;
      try {
        return JSON.parse(text) as RecordingBundleManifest;
      } catch {
        return null;
      }
    },
    async writeSegment(recordingId, fileName, blob) {
      const id = sanitizeId(recordingId);
      return withLock(`${id}:seg:${fileName}`, async () => {
        const dir = await getBundleDir(id, true);
        if (!dir) return 0;
        const segDir = await getSubDir(dir, "segments", true);
        if (!segDir) return 0;
        const handle = await segDir.getFileHandle(fileName, { create: true });
        const writable = await handle.createWritable();
        try {
          await writable.write(blob);
          await writable.close();
          return blob.size;
        } catch (error) {
          await writable.abort().catch(() => undefined);
          throw error;
        }
      });
    },
    async readSegment(recordingId, fileName) {
      const dir = await getBundleDir(recordingId, false);
      if (!dir) return null;
      const segDir = await getSubDir(dir, "segments", false);
      if (!segDir) return null;
      try {
        const handle = await segDir.getFileHandle(fileName, { create: false });
        return await handle.getFile();
      } catch {
        return null;
      }
    },
    async writeFallbackFrame(recordingId, fileName, dataUrl) {
      const id = sanitizeId(recordingId);
      await withLock(`${id}:fb:${fileName}`, async () => {
        const dir = await getBundleDir(id, true);
        if (!dir) return;
        const fbDir = await getSubDir(dir, "fallback-frames", true);
        if (!fbDir) return;
        await writeTextFile(fbDir, fileName, dataUrl);
      });
    },
    async readFallbackFrame(recordingId, fileName) {
      const dir = await getBundleDir(recordingId, false);
      if (!dir) return null;
      const fbDir = await getSubDir(dir, "fallback-frames", false);
      if (!fbDir) return null;
      return await readTextFile(fbDir, fileName);
    },
    async appendPointerTrace(recordingId, events) {
      if (events.length === 0) return;
      const id = sanitizeId(recordingId);
      const chunk = `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
      await withLock(`${id}:trace`, async () => {
        const dir = await getBundleDir(id, true);
        if (!dir) return;
        await appendTextFile(dir, "pointer-trace.jsonl", chunk);
      });
    },
    async readPointerTrace(recordingId) {
      const dir = await getBundleDir(recordingId, false);
      if (!dir) return [];
      const text = await readTextFile(dir, "pointer-trace.jsonl");
      return text ? parseJsonLines<PointerTraceEvent>(text) : [];
    },
    async appendDomSnapshot(recordingId, snapshot) {
      const id = sanitizeId(recordingId);
      const line = `${JSON.stringify(snapshot)}\n`;
      await withLock(`${id}:dom`, async () => {
        const dir = await getBundleDir(id, true);
        if (!dir) return;
        await appendTextFile(dir, "dom-snapshots.jsonl", line);
      });
    },
    async readDomSnapshots(recordingId) {
      const dir = await getBundleDir(recordingId, false);
      if (!dir) return [];
      const text = await readTextFile(dir, "dom-snapshots.jsonl");
      return text ? parseJsonLines<DomSetSnapshot>(text) : [];
    },
    async writeBlueprint(recordingId, blueprint) {
      const id = sanitizeId(recordingId);
      await withLock(`${id}:blueprint`, async () => {
        const dir = await getBundleDir(id, true);
        if (!dir) return;
        await writeTextFile(dir, "blueprint.json", JSON.stringify(blueprint, null, 2));
      });
    },
    async readBlueprint(recordingId) {
      const dir = await getBundleDir(recordingId, false);
      if (!dir) return null;
      const text = await readTextFile(dir, "blueprint.json");
      if (!text) return null;
      try {
        return JSON.parse(text) as StoredBlueprint;
      } catch {
        return null;
      }
    },
    async deleteRecording(recordingId) {
      const root = await getRootDir(false);
      if (!root) return;
      try {
        await root.removeEntry(sanitizeId(recordingId), { recursive: true });
      } catch {
        // Already removed or absent.
      }
    },
    async pruneOldRecordings(maxKeep = MAX_RETAINED_BUNDLES) {
      const root = await getRootDir(false);
      if (!root) return;
      const entries: Array<{ name: string; startedAt: number }> = [];
      const iterable = root as unknown as AsyncIterable<[string, FileSystemHandle]>;
      if (typeof iterable[Symbol.asyncIterator] !== "function") return;
      try {
        for await (const [name, handle] of iterable) {
          if (handle.kind !== "directory") continue;
          const manifest = await this.readManifest(name);
          entries.push({ name, startedAt: manifest?.startedAt ?? 0 });
        }
      } catch {
        return;
      }
      if (entries.length <= maxKeep) return;
      entries.sort((a, b) => a.startedAt - b.startedAt);
      const toRemove = entries.slice(0, entries.length - maxKeep);
      for (const item of toRemove) {
        await this.deleteRecording(item.name);
      }
    },
  };
}
