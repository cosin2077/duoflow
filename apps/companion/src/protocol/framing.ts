const HEADER_BYTES = 4;
const DEFAULT_MAX_INBOUND_BYTES = 16 * 1024 * 1024;
const MAX_OUTBOUND_FRAME_BYTES = 1024 * 1024;
const RESPONSE_CHUNK_BYTES = 500_000;

export class NativeProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NativeProtocolError";
  }
}

export function encodePayloadFrame(payload: Buffer): Buffer {
  if (payload.byteLength === 0 || payload.byteLength + HEADER_BYTES >= MAX_OUTBOUND_FRAME_BYTES) {
    throw new NativeProtocolError("Native outbound message exceeds Chrome's one-megabyte limit");
  }
  const frame = Buffer.allocUnsafe(HEADER_BYTES + payload.byteLength);
  frame.writeUInt32LE(payload.byteLength, 0);
  payload.copy(frame, HEADER_BYTES);
  return frame;
}

export function encodeFrame(message: unknown): Buffer {
  let payload: Buffer;
  try {
    payload = Buffer.from(JSON.stringify(message), "utf8");
  } catch {
    throw new NativeProtocolError("Native message is not JSON serializable");
  }
  return encodePayloadFrame(payload);
}

export function encodeResponseFrames(message: unknown): Buffer[] {
  let payload: Buffer;
  try {
    payload = Buffer.from(JSON.stringify(message), "utf8");
  } catch {
    throw new NativeProtocolError("Native message is not JSON serializable");
  }
  // Reuse the payload already serialized for the length check instead of
  // stringifying the same message twice.
  if (payload.byteLength + HEADER_BYTES < MAX_OUTBOUND_FRAME_BYTES)
    return [encodePayloadFrame(payload)];
  if (typeof message !== "object" || message === null || !("id" in message)) {
    throw new NativeProtocolError("Chunked native responses require a request identifier");
  }
  const id = message.id;
  if (typeof id !== "string" || id.length === 0 || id.length > 128) {
    throw new NativeProtocolError("Chunked native response identifier is invalid");
  }
  const total = Math.ceil(payload.byteLength / RESPONSE_CHUNK_BYTES);
  if (total > 128) throw new NativeProtocolError("Native response requires too many chunks");
  return Array.from({ length: total }, (_, index) =>
    encodeFrame({
      version: 1,
      id,
      kind: "chunk",
      index,
      total,
      data: payload
        .subarray(index * RESPONSE_CHUNK_BYTES, (index + 1) * RESPONSE_CHUNK_BYTES)
        .toString("base64"),
    }),
  );
}

/**
 * Buffers inbound chunks in a queue with a read offset instead of re-concatenating the
 * whole tail on every chunk, so a chunk costs its own bytes rather than the buffer's.
 *
 * A declared length outside the range desynchronizes the byte stream: the pending
 * bytes are dropped and the count is reported to the host instead of vanishing.
 */
export class FrameDecoder {
  private readonly chunks: Buffer[] = [];
  private bufferedBytes = 0;
  private offset = 0;
  private discardedBytes = 0;

  constructor(private readonly maxInboundBytes = DEFAULT_MAX_INBOUND_BYTES) {}

  /** Bytes dropped by the last desynchronizing protocol error, for host diagnostics. */
  takeDiscardedBytes(): number {
    const discarded = this.discardedBytes;
    this.discardedBytes = 0;
    return discarded;
  }

  push(chunk: Uint8Array): unknown[] {
    if (chunk.byteLength > 0) {
      this.chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      this.bufferedBytes += chunk.byteLength;
    }
    const messages: unknown[] = [];
    while (this.bufferedBytes - this.offset >= HEADER_BYTES) {
      const length = this.peek(HEADER_BYTES).readUInt32LE(0);
      if (length === 0 || length > this.maxInboundBytes) {
        this.discardedBytes += this.bufferedBytes - this.offset;
        this.reset();
        throw new NativeProtocolError("Invalid native inbound frame length");
      }
      const frameBytes = HEADER_BYTES + length;
      if (this.bufferedBytes - this.offset < frameBytes) break;
      const payload = this.peek(frameBytes).subarray(HEADER_BYTES, frameBytes);
      this.offset += frameBytes;
      this.compact();
      try {
        messages.push(JSON.parse(payload.toString("utf8")) as unknown);
      } catch {
        throw new NativeProtocolError("Native inbound frame is not valid JSON");
      }
    }
    this.compact();
    return messages;
  }

  private peek(bytes: number): Buffer {
    const first = this.chunks[0];
    if (first === undefined) throw new NativeProtocolError("Native inbound buffer is empty");
    if (first.byteLength - this.offset >= bytes) {
      return first.subarray(this.offset, this.offset + bytes);
    }
    return Buffer.concat(this.chunks, this.bufferedBytes).subarray(
      this.offset,
      this.offset + bytes,
    );
  }

  private compact(): void {
    while (this.chunks.length > 0) {
      const first = this.chunks[0];
      if (first === undefined) return;
      if (this.offset < first.byteLength) break;
      this.offset -= first.byteLength;
      this.chunks.shift();
    }
    if (this.chunks.length === 0) this.offset = 0;
    this.bufferedBytes = this.chunks.reduce((total, entry) => total + entry.byteLength, 0);
  }

  private reset(): void {
    this.chunks.length = 0;
    this.offset = 0;
    this.bufferedBytes = 0;
  }
}
