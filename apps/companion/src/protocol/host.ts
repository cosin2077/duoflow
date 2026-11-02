import { domainError, type NativeResponse } from "@web-assist/contracts";

import { encodeResponseFrames, FrameDecoder, NativeProtocolError } from "./framing.js";

export interface NativeMessageRouter {
  dispatch(message: unknown): Promise<NativeResponse>;
}

export class NativeHostSession {
  private readonly decoder = new FrameDecoder();
  private closed = false;

  constructor(private readonly router: NativeMessageRouter) {}

  /** Rejects new inbound work once the host is shutting down. */
  close(): void {
    this.closed = true;
  }

  async push(chunk: Uint8Array): Promise<Buffer[]> {
    if (this.closed) return [];
    let messages: unknown[];
    try {
      messages = this.decoder.push(chunk);
    } catch (error) {
      const discarded = this.decoder.takeDiscardedBytes();
      // A framing error is not fatal for the session: report it as a protocol
      // response frame so the extension sees a failure instead of a hung request.
      const failure: NativeResponse = {
        version: 1,
        id: "protocol",
        ok: false,
        error: domainError(
          "INVALID_MESSAGE",
          error instanceof NativeProtocolError
            ? `${error.message}（已丢弃 ${discarded} 字节）`
            : "Native inbound frame could not be decoded",
        ),
      };
      return encodeResponseFrames(failure);
    }
    const responses = await Promise.all(messages.map((message) => this.router.dispatch(message)));
    return responses.flatMap((response) => encodeResponseFrames(response));
  }
}
