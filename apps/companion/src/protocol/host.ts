import type { NativeResponse } from "@web-assist/contracts";

import { encodeResponseFrames, FrameDecoder } from "./framing.js";

export interface NativeMessageRouter {
  dispatch(message: unknown): Promise<NativeResponse>;
}

export class NativeHostSession {
  private readonly decoder = new FrameDecoder();

  constructor(private readonly router: NativeMessageRouter) {}

  async push(chunk: Uint8Array): Promise<Buffer[]> {
    const responses = await Promise.all(
      this.decoder.push(chunk).map((message) => this.router.dispatch(message)),
    );
    return responses.flatMap((response) => encodeResponseFrames(response));
  }
}
