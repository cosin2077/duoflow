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

export function encodeFrame(message: unknown): Buffer {
  let payload: Buffer;
  try {
    payload = Buffer.from(JSON.stringify(message), "utf8");
  } catch {
    throw new NativeProtocolError("Native message is not JSON serializable");
  }
  if (payload.byteLength === 0 || payload.byteLength + HEADER_BYTES >= MAX_OUTBOUND_FRAME_BYTES) {
    throw new NativeProtocolError("Native outbound message exceeds Chrome's one-megabyte limit");
  }
  const frame = Buffer.allocUnsafe(HEADER_BYTES + payload.byteLength);
  frame.writeUInt32LE(payload.byteLength, 0);
  payload.copy(frame, HEADER_BYTES);
  return frame;
}

export function encodeResponseFrames(message: unknown): Buffer[] {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  if (payload.byteLength + HEADER_BYTES < MAX_OUTBOUND_FRAME_BYTES) return [encodeFrame(message)];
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

export class FrameDecoder {
  private buffered = Buffer.alloc(0);

  constructor(private readonly maxInboundBytes = DEFAULT_MAX_INBOUND_BYTES) {}

  push(chunk: Uint8Array): unknown[] {
    if (chunk.byteLength > 0) this.buffered = Buffer.concat([this.buffered, chunk]);
    const messages: unknown[] = [];
    while (this.buffered.byteLength >= HEADER_BYTES) {
      const length = this.buffered.readUInt32LE(0);
      if (length === 0 || length > this.maxInboundBytes) {
        this.buffered = Buffer.alloc(0);
        throw new NativeProtocolError("Invalid native inbound frame length");
      }
      const frameBytes = HEADER_BYTES + length;
      if (this.buffered.byteLength < frameBytes) break;
      const payload = this.buffered.subarray(HEADER_BYTES, frameBytes);
      this.buffered = this.buffered.subarray(frameBytes);
      try {
        messages.push(JSON.parse(payload.toString("utf8")) as unknown);
      } catch {
        throw new NativeProtocolError("Native inbound frame is not valid JSON");
      }
    }
    return messages;
  }
}
