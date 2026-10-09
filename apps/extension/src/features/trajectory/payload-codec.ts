import type { TrajectoryPayloadRecord } from "../../platform/storage/database";

const MAX_RAW_BYTES = 32 * 1024 * 1024;
export function assertPayloadExpansionBudget(rows: readonly TrajectoryPayloadRecord[]): void {
  const total = rows.reduce(
    (sum, row) => sum + (row.codec ? (row.rawBytes ?? Infinity) : row.bytes),
    0,
  );
  if (!Number.isFinite(total) || total > 256 * 1024 * 1024)
    throw Error("执行记录展开超过256MiB预算");
}
async function transform(
  bytes: Uint8Array,
  codec: CompressionStream | DecompressionStream,
  limit: number,
): Promise<Uint8Array> {
  const writing = new Blob([bytes.slice().buffer]).stream().pipeTo(codec.writable);
  void writing.catch(() => undefined);
  const reader = codec.readable.getReader(),
    chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > limit) throw Error("recording_payload_size_invalid");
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
export async function packTrajectoryPayload(
  row: TrajectoryPayloadRecord,
): Promise<TrajectoryPayloadRecord> {
  if (row.text.length < 2048 || typeof CompressionStream !== "function") return row;
  try {
    const raw = new TextEncoder().encode(row.text);
    if (raw.byteLength > MAX_RAW_BYTES) return row;
    const compressed = await transform(raw, new CompressionStream("gzip"), MAX_RAW_BYTES);
    if (compressed.byteLength + 64 >= raw.byteLength) return row;
    return {
      ...row,
      text: "",
      codec: "gzip",
      rawBytes: raw.byteLength,
      compressed: compressed.buffer as ArrayBuffer,
      bytes: compressed.byteLength + 64,
    };
  } catch {
    return row;
  }
}
export async function unpackTrajectoryPayload(
  row: TrajectoryPayloadRecord,
): Promise<TrajectoryPayloadRecord> {
  if (!row.codec) return row;
  if (
    row.codec !== "gzip" ||
    !(row.compressed instanceof ArrayBuffer) ||
    !Number.isInteger(row.rawBytes) ||
    (row.rawBytes ?? 0) > MAX_RAW_BYTES ||
    (row.rawBytes ?? 0) < 0
  )
    throw Error("recording_payload_codec_invalid");
  const bytes = await transform(
    new Uint8Array(row.compressed),
    new DecompressionStream("gzip"),
    row.rawBytes ?? 0,
  );
  if (bytes.byteLength !== row.rawBytes) throw Error("recording_payload_size_invalid");
  return { ...row, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
}
