export interface ZipInput {
  path: string;
  chunks: AsyncIterable<Uint8Array>;
}
const MAX_ZIP_BYTES = 512 * 1024 * 1024;
const table = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
export async function* textChunks(text: string): AsyncGenerator<Uint8Array> {
  for (let start = 0; start < text.length; ) {
    let end = Math.min(text.length, start + 64 * 1024);
    if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1] ?? "")) end--;
    yield new TextEncoder().encode(text.slice(start, end));
    start = end;
  }
}
export async function streamingZip(
  files: AsyncIterable<ZipInput>,
  options: { signal?: AbortSignal } = {},
): Promise<Blob> {
  const parts: BlobPart[] = [];
  const directory: Array<{
    name: Uint8Array;
    raw: number;
    compressed: number;
    crc: number;
    offset: number;
    method: number;
  }> = [];
  let offset = 0;
  let sinceYield = 0;
  const check = () => {
    options.signal?.throwIfAborted();
  };
  const append = (bytes: Uint8Array) => {
    check();
    if (offset + bytes.byteLength > MAX_ZIP_BYTES) throw new Error("会话ZIP超过512MiB上限");
    parts.push(bytes.slice().buffer as ArrayBuffer);
    offset += bytes.byteLength;
  };
  const yieldIfNeeded = async (size: number) => {
    sinceYield += size;
    if (sinceYield >= 2 * 1024 * 1024) {
      sinceYield = 0;
      await new Promise((resolve) => setTimeout(resolve, 0));
      check();
    }
  };
  let rejectInterrupted: (reason: unknown) => void = () => undefined;
  const interrupted = new Promise<never>((_, reject) => {
    rejectInterrupted = reject;
  });
  void interrupted.catch(() => undefined);
  let stopped = false;
  let cancelStream: (reason: unknown) => void = () => undefined;
  const fail = (reason: unknown) => {
    if (stopped) return;
    stopped = true;
    rejectInterrupted(reason);
    cancelStream(reason);
  };
  const onAbort = () =>
    fail(options.signal?.reason ?? new DOMException("轨迹导出已取消", "AbortError"));
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  const fileIterator = files[Symbol.asyncIterator]();
  let finished = false;
  try {
    while (true) {
      const nextFile = await Promise.race([fileIterator.next(), interrupted]);
      if (nextFile.done) break;
      const file = nextFile.value;
      check();
      if (directory.length >= 60000) throw new Error("会话ZIP文件数量超限");
      if (file.path.startsWith("/") || file.path.split("/").some((part) => !part || part === ".."))
        throw new Error("ZIP路径无效");
      const name = new TextEncoder().encode(file.path);
      if (name.length > 65535) throw new Error("ZIP路径过长");
      let compressor: CompressionStream | undefined;
      try {
        compressor = new CompressionStream("deflate-raw");
      } catch {
        /* Use valid stored entries on hosts without raw DEFLATE. */
      }
      const row = {
        name,
        raw: 0,
        compressed: 0,
        crc: 0xffffffff,
        offset,
        method: compressor ? 8 : 0,
      };
      const header = new Uint8Array(30 + name.length),
        view = new DataView(header.buffer);
      view.setUint32(0, 0x04034b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 0x0808, true);
      view.setUint16(8, row.method, true);
      view.setUint16(26, name.length, true);
      header.set(name, 30);
      append(header);
      const writer = compressor?.writable.getWriter(),
        reader = compressor?.readable.getReader();
      cancelStream = (reason) => {
        const cleanup: Promise<unknown>[] = [];
        try {
          if (writer) cleanup.push(writer.abort(reason));
        } catch {
          /* Preserve the original failure. */
        }
        try {
          if (reader) cleanup.push(reader.cancel(reason));
        } catch {
          /* Preserve the original failure. */
        }
        void Promise.allSettled(cleanup);
      };
      const reading = reader
        ? (async () => {
            while (true) {
              check();
              const item = await reader.read();
              if (item.done) break;
              row.compressed += item.value.length;
              append(item.value);
              await yieldIfNeeded(item.value.length);
            }
          })()
        : Promise.resolve();
      void reading.catch(fail);
      const chunks = file.chunks[Symbol.asyncIterator]();
      let chunksFinished = false;
      try {
        while (true) {
          const next = await Promise.race([chunks.next(), interrupted]);
          if (next.done) {
            chunksFinished = true;
            break;
          }
          const bytes = next.value;
          check();
          row.raw += bytes.length;
          if (row.raw > 0xffffffff) throw new Error("JSONL文件超过ZIP32限制");
          for (const byte of bytes)
            row.crc = (row.crc >>> 8) ^ (table[(row.crc ^ byte) & 255] ?? 0);
          if (writer) await Promise.race([writer.write(new Uint8Array(bytes)), interrupted]);
          else {
            row.compressed += bytes.length;
            append(bytes);
          }
          await yieldIfNeeded(bytes.length);
        }
        await Promise.race([writer?.close() ?? Promise.resolve(), interrupted]);
        await Promise.race([reading, interrupted]);
      } catch (error) {
        fail(error);
        throw error;
      } finally {
        if (!chunksFinished)
          void Promise.resolve()
            .then(() => chunks.return?.())
            .catch(() => undefined);
        try {
          writer?.releaseLock();
        } catch {
          /* A failed host may retain an in-flight write. */
        }
        try {
          reader?.releaseLock();
        } catch {
          /* Cancellation remains best effort. */
        }
        cancelStream = () => undefined;
      }
      row.crc = (row.crc ^ 0xffffffff) >>> 0;
      const descriptor = new Uint8Array(16),
        dv = new DataView(descriptor.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(4, row.crc, true);
      dv.setUint32(8, row.compressed, true);
      dv.setUint32(12, row.raw, true);
      append(descriptor);
      directory.push(row);
    }
    const start = offset;
    for (const row of directory) {
      const central = new Uint8Array(46 + row.name.length),
        view = new DataView(central.buffer);
      view.setUint32(0, 0x02014b50, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 20, true);
      view.setUint16(8, 0x0808, true);
      view.setUint16(10, row.method, true);
      view.setUint32(16, row.crc, true);
      view.setUint32(20, row.compressed, true);
      view.setUint32(24, row.raw, true);
      view.setUint16(28, row.name.length, true);
      view.setUint32(42, row.offset, true);
      central.set(row.name, 46);
      append(central);
    }
    const size = offset - start,
      end = new Uint8Array(22),
      view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, directory.length, true);
    view.setUint16(10, directory.length, true);
    view.setUint32(12, size, true);
    view.setUint32(16, start, true);
    append(end);
    check();
    const result = new Blob(parts, { type: "application/zip" });
    finished = true;
    return result;
  } catch (error) {
    fail(error);
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    if (!finished)
      void Promise.resolve()
        .then(() => fileIterator.return?.())
        .catch(() => undefined);
  }
}
