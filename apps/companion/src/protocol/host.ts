import type { NativeResponse } from "@web-assist/contracts";

import { encodeResponseFrames, FrameDecoder } from "./framing.js";

export interface NativeMessageRouter {
  dispatch(message: unknown): Promise<NativeResponse>;
}

export class NativeHostSession {
  private readonly decoder = new FrameDecoder();

  constructor(private readonly router: NativeMessageRouter) {}

  async push(chunk: Uint8Array): Promise<Buffer[]> {
    const frames: Buffer[] = [];
    for (const message of this.decoder.push(chunk)) {
      frames.push(...encodeResponseFrames(await this.router.dispatch(message)));
    }
    return frames;
  }
}
