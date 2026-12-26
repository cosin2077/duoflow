import type { CanonicalMessage, ToolCall } from "@duoflow/contracts";
import { CanonicalMessageSchema, ToolCallSchema } from "@duoflow/contracts";
import type { DuoFlowDatabase, TextBlobRecord } from "./database";

export const EXTERNAL_TEXT_THRESHOLD_BYTES = 16 * 1024;
export const STORED_TEXT_PREVIEW_CHARS = 240;
export const STORED_MESSAGE_SCHEMA_VERSION = 2;
const DEFAULT_LRU_MAX_BYTES = 32 * 1024 * 1024;

export interface TextBlobRef {
  sha256: string;
  bytes: number;
  encoding: "gzip" | "utf8";
}

export type StoredMessageRecord = CanonicalMessage & {
  seq?: number;
  _v?: number;
  _contentBlob?: TextBlobRef;
  _toolResultBlob?: TextBlobRef;
};

export type StoredToolCallRecord = ToolCall & {
  _v?: number;
  _observationBlob?: TextBlobRef;
};

export interface PreparedTextBlob {
  record: TextBlobRecord;
  rawText: string;
}

export interface PreparedStoredMessage {
  record: StoredMessageRecord;
  blobs: PreparedTextBlob[];
}

export interface PreparedStoredToolCall {
  record: StoredToolCallRecord;
  blobs: PreparedTextBlob[];
}

export interface MessagePageResult {
  messages: CanonicalMessage[];
  /** Sequence number of the oldest message in this page, for cursor pagination (`beforeSeq`). */
  oldestSeq: number | null;
  /** Sequence number of the newest message in this page. */
  newestSeq: number | null;
  hasMore: boolean;
}

class BoundedTextLruCache {
  private readonly entries = new Map<string, { text: string; bytes: number }>();
  private totalBytes = 0;

  constructor(private readonly maxBytes = DEFAULT_LRU_MAX_BYTES) {}

  get(key: string): string | undefined {
    const found = this.entries.get(key);
    if (!found) return undefined;
    // Refresh recency
    this.entries.delete(key);
    this.entries.set(key, found);
    return found.text;
  }

  set(key: string, text: string, bytes: number): void {
    if (bytes > this.maxBytes) return;
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.entries.delete(key);
    }
    while (this.totalBytes + bytes > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) this.totalBytes -= oldest.bytes;
    }
    this.entries.set(key, { text, bytes });
    this.totalBytes += bytes;
  }

  delete(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.totalBytes -= existing.bytes;
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

const globalTextBlobCache = new BoundedTextLruCache(DEFAULT_LRU_MAX_BYTES);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function clearTextBlobCache(): void {
  globalTextBlobCache.clear();
}

export function getCachedTextBlob(sha256: string): string | undefined {
  return globalTextBlobCache.get(sha256);
}

export function cachePreparedTextBlobs(blobs: readonly PreparedTextBlob[]): void {
  for (const item of blobs) {
    globalTextBlobCache.set(item.record.sha256, item.rawText, item.record.bytes);
  }
}

export async function hashTextSha256(text: string): Promise<string> {
  const rawBytes = textEncoder.encode(text) as Uint8Array<ArrayBuffer>;
  const digest = await crypto.subtle.digest("SHA-256", rawBytes);
  return toHex(digest);
}

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function isTextBlobRef(value: unknown): value is TextBlobRef {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.sha256 === "string" &&
    rec.sha256.length === 64 &&
    typeof rec.bytes === "number" &&
    (rec.encoding === "gzip" || rec.encoding === "utf8")
  );
}

const MAX_TEXT_BLOB_BYTES = 32 * 1024 * 1024;

async function transformBytes(
  bytes: Uint8Array,
  codec: CompressionStream | DecompressionStream,
  limit = MAX_TEXT_BLOB_BYTES,
): Promise<Uint8Array> {
  const writer = codec.writable.getWriter();
  const writing = (async () => {
    await writer.write(bytes as Uint8Array<ArrayBuffer>);
    await writer.close();
  })();
  void writing.catch(() => undefined);
  const reader = codec.readable.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > limit) throw new Error("text_blob_size_limit_exceeded");
      chunks.push(next.value);
    }
    await writing;
    const result = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  } catch (error) {
    void reader.cancel(error).catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function extractByteView(data: unknown): Uint8Array | null {
  if (!data || typeof data !== "object") return null;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (
    data instanceof ArrayBuffer ||
    Object.prototype.toString.call(data) === "[object ArrayBuffer]"
  ) {
    return new Uint8Array(data as ArrayBuffer);
  }
  return null;
}

async function compressUtf8ToArrayBuffer(
  rawBytes: Uint8Array<ArrayBuffer>,
): Promise<{ data: ArrayBuffer; encoding: "gzip" | "utf8" }> {
  if (typeof CompressionStream === "function" && rawBytes.byteLength <= MAX_TEXT_BLOB_BYTES) {
    try {
      const compressed = await transformBytes(rawBytes, new CompressionStream("gzip"));
      if (compressed.byteLength < rawBytes.byteLength) {
        return { data: compressed.slice().buffer, encoding: "gzip" };
      }
    } catch {
      // Fallback cleanly to uncompressed UTF-8 ArrayBuffer in runtimes without gzip stream support.
    }
  }
  return { data: rawBytes.slice().buffer, encoding: "utf8" };
}

async function decompressRecordToText(
  row: TextBlobRecord,
  fallbackEncoding: "gzip" | "utf8",
): Promise<string> {
  const encoding = row.encoding ?? fallbackEncoding;
  let byteView = extractByteView(row.data);
  if (!byteView) {
    const legacyBlob = (row as unknown as { blob?: Blob }).blob;
    if (legacyBlob && typeof legacyBlob.arrayBuffer === "function") {
      byteView = new Uint8Array(await legacyBlob.arrayBuffer());
    } else {
      throw new Error("text_blob_data_invalid");
    }
  }
  if (encoding === "gzip" && typeof DecompressionStream === "function") {
    const rawBytes = await transformBytes(
      byteView,
      new DecompressionStream("gzip"),
      Math.max(row.bytes, MAX_TEXT_BLOB_BYTES),
    );
    return textDecoder.decode(rawBytes);
  }
  return textDecoder.decode(byteView);
}

async function prepareTextBlob(
  text: string,
  now: number,
  preparedByText: Map<string, { ref: TextBlobRef; blob: PreparedTextBlob }>,
): Promise<{ ref: TextBlobRef; blob: PreparedTextBlob }> {
  const cachedPrepared = preparedByText.get(text);
  if (cachedPrepared) return cachedPrepared;

  const rawBytes = textEncoder.encode(text) as Uint8Array<ArrayBuffer>;
  const digest = await crypto.subtle.digest("SHA-256", rawBytes);
  const sha256 = toHex(digest);
  const { data, encoding } = await compressUtf8ToArrayBuffer(rawBytes);
  const record: TextBlobRecord = {
    sha256,
    bytes: rawBytes.byteLength,
    encoding,
    data,
    createdAt: now,
    lastUsedAt: now,
  };
  const entry = {
    ref: { sha256, bytes: rawBytes.byteLength, encoding } satisfies TextBlobRef,
    blob: { record, rawText: text },
  };
  preparedByText.set(text, entry);
  return entry;
}

function textByteLengthQuick(value: string): number {
  // Fast conservative check before encoding: UTF-8 is at most 3 bytes per UTF-16 code unit.
  if (value.length * 3 < EXTERNAL_TEXT_THRESHOLD_BYTES) return value.length;
  return textEncoder.encode(value).byteLength;
}

/**
 * Prepares a CanonicalMessage for O(1) IndexedDB storage.
 * Runs all async SHA-256 + gzip work OUTSIDE any IndexedDB transaction so IDB transactions
 * never auto-commit mid-flight.
 */
export async function prepareStoredMessage(
  message: CanonicalMessage,
  options: { seq?: number; now?: number } = {},
): Promise<PreparedStoredMessage> {
  const now = options.now ?? Date.now();
  const preparedByText = new Map<string, { ref: TextBlobRef; blob: PreparedTextBlob }>();
  const blobs: PreparedTextBlob[] = [];
  const addedHashes = new Set<string>();

  const record: StoredMessageRecord = {
    ...message,
    ...(options.seq !== undefined ? { seq: options.seq } : {}),
    _v: STORED_MESSAGE_SCHEMA_VERSION,
  };

  if (textByteLengthQuick(message.content) >= EXTERNAL_TEXT_THRESHOLD_BYTES) {
    const prepared = await prepareTextBlob(message.content, now, preparedByText);
    record.content = message.content.slice(0, STORED_TEXT_PREVIEW_CHARS);
    record._contentBlob = prepared.ref;
    if (!addedHashes.has(prepared.ref.sha256)) {
      addedHashes.add(prepared.ref.sha256);
      blobs.push(prepared.blob);
    }
  }

  if (
    message.toolResult &&
    typeof message.toolResult.result === "string" &&
    textByteLengthQuick(message.toolResult.result) >= EXTERNAL_TEXT_THRESHOLD_BYTES
  ) {
    const prepared = await prepareTextBlob(message.toolResult.result, now, preparedByText);
    record.toolResult = {
      ...message.toolResult,
      result: message.toolResult.result.slice(0, STORED_TEXT_PREVIEW_CHARS),
    };
    record._toolResultBlob = prepared.ref;
    if (!addedHashes.has(prepared.ref.sha256)) {
      addedHashes.add(prepared.ref.sha256);
      blobs.push(prepared.blob);
    }
  }

  return { record, blobs };
}

export async function prepareStoredMessages(
  messages: readonly CanonicalMessage[],
  options: { seqById?: ReadonlyMap<string, number>; now?: number } = {},
): Promise<{ records: StoredMessageRecord[]; blobs: PreparedTextBlob[] }> {
  const now = options.now ?? Date.now();
  const records: StoredMessageRecord[] = [];
  const blobs: PreparedTextBlob[] = [];
  const addedHashes = new Set<string>();

  for (const message of messages) {
    const seq = options.seqById?.get(message.id);
    const prepared = await prepareStoredMessage(message, {
      ...(seq !== undefined ? { seq } : {}),
      now,
    });
    records.push(prepared.record);
    for (const blob of prepared.blobs) {
      if (!addedHashes.has(blob.record.sha256)) {
        addedHashes.add(blob.record.sha256);
        blobs.push(blob);
      }
    }
  }
  return { records, blobs };
}

export async function prepareStoredToolCall(
  toolCall: ToolCall,
  now = Date.now(),
): Promise<PreparedStoredToolCall> {
  const record: StoredToolCallRecord = {
    ...toolCall,
    _v: STORED_MESSAGE_SCHEMA_VERSION,
  };
  if (
    typeof toolCall.observation !== "string" ||
    textByteLengthQuick(toolCall.observation) < EXTERNAL_TEXT_THRESHOLD_BYTES
  ) {
    return { record, blobs: [] };
  }
  const preparedByText = new Map<string, { ref: TextBlobRef; blob: PreparedTextBlob }>();
  const prepared = await prepareTextBlob(toolCall.observation, now, preparedByText);
  record.observation = toolCall.observation.slice(0, STORED_TEXT_PREVIEW_CHARS);
  record._observationBlob = prepared.ref;
  return { record, blobs: [prepared.blob] };
}

/**
 * Persists prepared text blobs inside an active IndexedDB `"rw"` transaction that includes
 * BOTH `database.textBlobs` and the referencing table (`database.messages` / `database.toolCalls`)
 * so a blob is never visible without its reference and concurrent GC can never delete it.
 *
 * Call `cachePreparedTextBlobs(blobs)` AFTER the transaction commits to warm the in-memory LRU.
 */
export async function persistPreparedTextBlobsInTx(
  database: DuoFlowDatabase,
  blobs: readonly PreparedTextBlob[],
): Promise<void> {
  if (blobs.length === 0) return;
  const uniqueByHash = new Map<string, PreparedTextBlob>();
  for (const item of blobs) {
    uniqueByHash.set(item.record.sha256, item);
  }
  const items = [...uniqueByHash.values()];
  const existing = await database.textBlobs.bulkGet(items.map((item) => item.record.sha256));
  const toPut: TextBlobRecord[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (!existing[i]) {
      toPut.push(item.record);
    }
  }
  if (toPut.length > 0) {
    await database.textBlobs.bulkPut(toPut);
  }
}

function formatByteLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function stripMessageStorageFields(row: StoredMessageRecord): CanonicalMessage {
  const { seq: _seq, _v: _version, _contentBlob: _cBlob, _toolResultBlob: _tBlob, ...rest } = row;
  return rest as CanonicalMessage;
}

export function stripToolCallStorageFields(row: StoredToolCallRecord): ToolCall {
  const { _v: _version, _observationBlob: _oBlob, ...rest } = row;
  return rest as ToolCall;
}

async function loadBlobTextsByHash(
  database: DuoFlowDatabase,
  refs: readonly TextBlobRef[],
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const missingRefs = new Map<string, TextBlobRef>();

  for (const ref of refs) {
    const cached = globalTextBlobCache.get(ref.sha256);
    if (cached !== undefined) {
      resolved.set(ref.sha256, cached);
    } else if (!missingRefs.has(ref.sha256)) {
      missingRefs.set(ref.sha256, ref);
    }
  }

  if (missingRefs.size === 0) return resolved;

  const hashes = [...missingRefs.keys()];
  const rows = await database.textBlobs.bulkGet(hashes);
  await Promise.all(
    rows.map(async (row, index) => {
      const hash = hashes[index]!;
      const ref = missingRefs.get(hash)!;
      if (!row) return;
      try {
        const text = await decompressRecordToText(row, ref.encoding);
        globalTextBlobCache.set(hash, text, row.bytes || ref.bytes);
        resolved.set(hash, text);
      } catch {
        // Leave unresolved so caller falls back to stored preview cleanly.
      }
    }),
  );

  return resolved;
}

/**
 * Hydrates stored message rows back to clean `CanonicalMessage` instances.
 * - Uses Validate-on-Write / Trust-on-Read for `_v === 2` rows (zero redundant Zod recursion).
 * - Legacy rows without `_v` still validate through `CanonicalMessageSchema.parse`.
 * - Batches any externalized `$textBlob` lookups into a single IDB `bulkGet` + LRU cache.
 */
export async function hydrateStoredMessages(
  database: DuoFlowDatabase,
  rows: readonly StoredMessageRecord[],
  options: { hydrateBlobs?: boolean } = {},
): Promise<CanonicalMessage[]> {
  if (rows.length === 0) return [];
  const shouldHydrate = options.hydrateBlobs !== false;
  const refs: TextBlobRef[] = [];

  if (shouldHydrate) {
    for (const row of rows) {
      if (isTextBlobRef(row._contentBlob)) refs.push(row._contentBlob);
      if (isTextBlobRef(row._toolResultBlob)) refs.push(row._toolResultBlob);
    }
  }

  const resolvedTexts =
    refs.length > 0 ? await loadBlobTextsByHash(database, refs) : new Map<string, string>();

  return rows.map((row) => {
    const clean = stripMessageStorageFields(row);
    const hasContentBlob = isTextBlobRef(row._contentBlob);
    const hasToolBlob = isTextBlobRef(row._toolResultBlob);

    if (hasContentBlob) {
      if (shouldHydrate) {
        const full = resolvedTexts.get(row._contentBlob!.sha256);
        clean.content =
          full !== undefined
            ? full
            : `${clean.content}\n\n[长文本内容已清理，原大小 ${formatByteLabel(row._contentBlob!.bytes)}]`;
      } else {
        clean.content = `${clean.content}… [完整内容 ${formatByteLabel(row._contentBlob!.bytes)}]`;
      }
    }

    if (hasToolBlob && clean.toolResult) {
      if (shouldHydrate) {
        const full = resolvedTexts.get(row._toolResultBlob!.sha256);
        clean.toolResult = {
          ...clean.toolResult,
          result:
            full !== undefined
              ? full
              : `${clean.toolResult.result}\n\n[长文本内容已清理，原大小 ${formatByteLabel(row._toolResultBlob!.bytes)}]`,
        };
      } else {
        clean.toolResult = {
          ...clean.toolResult,
          result: `${clean.toolResult.result}… [完整内容 ${formatByteLabel(row._toolResultBlob!.bytes)}]`,
        };
      }
    }

    return row._v === STORED_MESSAGE_SCHEMA_VERSION ? clean : CanonicalMessageSchema.parse(clean);
  });
}

export async function hydrateStoredMessage(
  database: DuoFlowDatabase,
  row: StoredMessageRecord,
  options: { hydrateBlobs?: boolean } = {},
): Promise<CanonicalMessage> {
  const [hydrated] = await hydrateStoredMessages(database, [row], options);
  return hydrated!;
}

export async function hydrateStoredToolCalls(
  database: DuoFlowDatabase,
  rows: readonly StoredToolCallRecord[],
): Promise<ToolCall[]> {
  if (rows.length === 0) return [];
  const refs: TextBlobRef[] = [];
  for (const row of rows) {
    if (isTextBlobRef(row._observationBlob)) refs.push(row._observationBlob);
  }
  const resolvedTexts =
    refs.length > 0 ? await loadBlobTextsByHash(database, refs) : new Map<string, string>();
  return rows.map((row) => {
    const clean = stripToolCallStorageFields(row);
    if (isTextBlobRef(row._observationBlob)) {
      const full = resolvedTexts.get(row._observationBlob.sha256);
      clean.observation =
        full !== undefined
          ? full
          : `${clean.observation ?? ""}\n\n[长文本内容已清理，原大小 ${formatByteLabel(row._observationBlob.bytes)}]`;
    }
    return row._v === STORED_MESSAGE_SCHEMA_VERSION ? clean : ToolCallSchema.parse(clean);
  });
}

export async function hydrateStoredToolCall(
  database: DuoFlowDatabase,
  row: StoredToolCallRecord,
): Promise<ToolCall> {
  const [hydrated] = await hydrateStoredToolCalls(database, [row]);
  return hydrated!;
}

/**
 * Atomic mark-and-sweep GC inside an active `"rw"` transaction locking
 * `[database.messages, database.toolCalls, database.textBlobs]`.
 */
export async function gcUnreferencedTextBlobsInTx(
  database: DuoFlowDatabase,
): Promise<{ removedBlobs: number; freedBytes: number; removedHashes: string[] }> {
  const referenced = new Set<string>();
  await database.messages.each((raw) => {
    const row = raw as StoredMessageRecord;
    if (isTextBlobRef(row._contentBlob)) referenced.add(row._contentBlob.sha256);
    if (isTextBlobRef(row._toolResultBlob)) referenced.add(row._toolResultBlob.sha256);
  });
  await database.toolCalls.each((raw) => {
    const row = raw as StoredToolCallRecord;
    if (isTextBlobRef(row._observationBlob)) referenced.add(row._observationBlob.sha256);
  });

  const orphanHashes: string[] = [];
  let freedBytes = 0;
  await database.textBlobs.each((blob) => {
    if (!referenced.has(blob.sha256)) {
      orphanHashes.push(blob.sha256);
      freedBytes += blob.data?.byteLength || blob.bytes;
    }
  });

  if (orphanHashes.length > 0) {
    await database.textBlobs.bulkDelete(orphanHashes);
  }
  return { removedBlobs: orphanHashes.length, freedBytes, removedHashes: orphanHashes };
}

/**
 * Atomic mark-and-sweep GC for unreferenced `textBlobs` after conversation deletion or cold pruning.
 * Runs scan and delete inside a single `"rw"` transaction over `[messages, toolCalls, textBlobs]`
 * so concurrent writers committing blobs + references atomically can never lose data.
 */
export async function gcUnreferencedTextBlobs(
  database: DuoFlowDatabase,
): Promise<{ removedBlobs: number; freedBytes: number }> {
  const result = await database.transaction(
    "rw",
    [database.messages, database.toolCalls, database.textBlobs],
    () => gcUnreferencedTextBlobsInTx(database),
  );
  for (const hash of result.removedHashes) {
    globalTextBlobCache.delete(hash);
  }
  return { removedBlobs: result.removedBlobs, freedBytes: result.freedBytes };
}

export interface PruneColdBlobsOptions {
  /** Only prune blobs belonging to messages older than this timestamp (ms). Default: Infinity (no age filter). */
  olderThanTimestamp?: number;
  /** Keep blobs in the newest N messages per conversation even if compacted. Default: 40. */
  keepRecentMessages?: number;
}

/**
 * Cold-data slimming ("瘦身清理"): keeps all messages, previews, compaction summaries,
 * `anchorUserId` goals, kept post-`throughMessageId` tails, and the newest `keepRecentMessages`
 * intact. NEVER prunes conversations that have not been compacted.
 * Runs read, rewrite, and orphan GC atomically inside a single `"rw"` transaction.
 */
export async function pruneColdTextBlobs(
  database: DuoFlowDatabase,
  options: PruneColdBlobsOptions = {},
): Promise<{ prunedBlobRefs: number; removedBlobs: number; freedBytes: number }> {
  const olderThan = options.olderThanTimestamp ?? Number.POSITIVE_INFINITY;
  const keepRecent = Math.max(0, options.keepRecentMessages ?? 40);

  const outcome = await database.transaction(
    "rw",
    [database.conversations, database.messages, database.toolCalls, database.textBlobs],
    async () => {
      const conversations = await database.conversations.toArray();
      const updatedRows: StoredMessageRecord[] = [];
      let prunedBlobRefs = 0;

      for (const conv of conversations) {
        const total = conv.messageIds.length;
        if (total === 0) continue;

        // Locate the latest verified compaction summary message in canonical `messageIds` order.
        let summaryIdx = -1;
        let summaryRow: StoredMessageRecord | undefined;
        const hintedIdx = (conv.activeStartSeq ?? 0) - 1;
        if (hintedIdx >= 0 && hintedIdx < total) {
          const hintedId = conv.messageIds[hintedIdx];
          if (hintedId !== undefined) {
            const candidate = (await database.messages.get(hintedId)) as
              | StoredMessageRecord
              | undefined;
            if (candidate?.contextSummary !== undefined) {
              summaryIdx = hintedIdx;
              summaryRow = candidate;
            }
          }
        }
        // Check tail after hintedIdx (or whole conversation if unhinted) for any newer compaction summary.
        const scanStart = summaryIdx >= 0 ? summaryIdx + 1 : 0;
        if (scanStart < total) {
          const chunkSize = 64;
          for (let end = total; end > scanStart; end -= chunkSize) {
            const start = Math.max(scanStart, end - chunkSize);
            const sliceIds = conv.messageIds.slice(start, end);
            const rows = (await database.messages.bulkGet(sliceIds)) as Array<
              StoredMessageRecord | undefined
            >;
            let found = false;
            for (let offset = rows.length - 1; offset >= 0; offset -= 1) {
              const row = rows[offset];
              if (row?.contextSummary !== undefined) {
                summaryIdx = start + offset;
                summaryRow = row;
                found = true;
                break;
              }
            }
            if (found) break;
          }
        }

        // Never prune conversations that have no verified compaction summary.
        if (summaryIdx <= 0 || !summaryRow?.contextSummary) continue;

        const throughId = summaryRow.contextSummary.throughMessageId;
        const throughIdx = throughId ? conv.messageIds.lastIndexOf(throughId) : -1;
        if (throughIdx < 0) continue;

        const anchorUserId = summaryRow.contextSummary.anchorUserId ?? null;
        // `projectModelContext` retains everything AFTER `throughIdx` (kept tail + summary + newer turns),
        // `anchorUserId`, and non-notice `role === "system"` messages. Also respect `keepRecent`.
        const compactedEndExclusive = Math.min(summaryIdx, throughIdx + 1);
        const recentProtectedStart = Math.max(0, total - keepRecent);
        const pruneEndExclusive = Math.min(compactedEndExclusive, recentProtectedStart);
        if (pruneEndExclusive <= 0) continue;

        const candidateIds = conv.messageIds
          .slice(0, pruneEndExclusive)
          .filter((id) => id !== anchorUserId);
        if (candidateIds.length === 0) continue;

        const rows = (await database.messages.bulkGet(candidateIds)) as Array<
          StoredMessageRecord | undefined
        >;
        for (const row of rows) {
          if (!row) continue;
          if (row.role === "system" && row.kind !== "notice") continue;
          if (row.createdAt > olderThan) continue;
          if (!isTextBlobRef(row._contentBlob) && !isTextBlobRef(row._toolResultBlob)) continue;

          const next: StoredMessageRecord = { ...row };
          if (isTextBlobRef(next._contentBlob)) {
            prunedBlobRefs += 1;
            next.content = `${next.content}\n\n[原始长文本已瘦身清理，原大小 ${formatByteLabel(next._contentBlob.bytes)}]`;
            delete next._contentBlob;
          }
          if (isTextBlobRef(next._toolResultBlob) && next.toolResult) {
            prunedBlobRefs += 1;
            next.toolResult = {
              ...next.toolResult,
              result: `${next.toolResult.result}\n\n[原始长文本已瘦身清理，原大小 ${formatByteLabel(next._toolResultBlob.bytes)}]`,
            };
            delete next._toolResultBlob;
          }
          updatedRows.push(next);
        }
      }

      if (updatedRows.length > 0) {
        await database.messages.bulkPut(updatedRows);
      }

      const gc = await gcUnreferencedTextBlobsInTx(database);
      return { prunedBlobRefs, ...gc };
    },
  );

  for (const hash of outcome.removedHashes) {
    globalTextBlobCache.delete(hash);
  }
  return {
    prunedBlobRefs: outcome.prunedBlobRefs,
    removedBlobs: outcome.removedBlobs,
    freedBytes: outcome.freedBytes,
  };
}
