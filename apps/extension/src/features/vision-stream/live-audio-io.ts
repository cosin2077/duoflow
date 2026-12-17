/**
 * Side Panel Web Audio I/O for real-time Gemini Live (`gemini-live-1` & `gemini-live-duplex-1`):
 * - `LiveAudioPlayer`: gapless 24 kHz mono PCM16 speaker playback with barge-in `interrupt()`.
 * - `LiveMicrophoneCapture`: explicit user-initiated 16 kHz mono PCM16 microphone capture with
 *   real-time RMS level metering and guaranteed track cleanup on stop.
 */

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x2000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function pcm16Base64ToFloat32(base64: string): Float32Array {
  const bytes = decodeBase64ToBytes(base64);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

export function downsampleFloat32ToPcm16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16000,
): Int16Array {
  if (input.length === 0) return new Int16Array(0);
  const ratio = inputSampleRate / targetSampleRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = input[idx] ?? 0;
    const s1 = input[Math.min(input.length - 1, idx + 1)] ?? s0;
    const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
  }
  return out;
}

export class LiveAudioPlayer {
  private context: AudioContext | undefined;
  private gainNode: GainNode | undefined;
  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private muted = false;
  private disposed = false;

  private ensureContext(): AudioContext | undefined {
    if (this.disposed || typeof AudioContext === "undefined") return undefined;
    if (!this.context || this.context.state === "closed") {
      this.context = new AudioContext({ sampleRate: 24000 });
      this.gainNode = this.context.createGain();
      this.gainNode.gain.value = this.muted ? 0 : 1;
      this.gainNode.connect(this.context.destination);
      this.nextPlayTime = 0;
    }
    if (this.context.state === "suspended") {
      void this.context.resume().catch(() => undefined);
    }
    return this.context;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.gainNode && this.context && this.context.state !== "closed") {
      this.gainNode.gain.setValueAtTime(muted ? 0 : 1, this.context.currentTime);
    }
    if (muted) {
      this.interrupt();
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  enqueuePcm16(base64: string, sampleRate = 24000): void {
    if (this.disposed || this.muted || !base64) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.gainNode) return;
    const samples = pcm16Base64ToFloat32(base64);
    if (samples.length === 0) return;

    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gainNode);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextPlayTime);
    this.nextPlayTime = startAt + buffer.duration;
    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
    };
    try {
      source.start(startAt);
    } catch {
      this.activeSources.delete(source);
    }
  }

  interrupt(): void {
    for (const source of [...this.activeSources]) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already-stopped sources.
      }
      this.activeSources.delete(source);
    }
    this.nextPlayTime = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.interrupt();
    const ctx = this.context;
    this.context = undefined;
    this.gainNode = undefined;
    if (ctx && ctx.state !== "closed") {
      void ctx.close().catch(() => undefined);
    }
  }
}

export interface LiveMicrophoneCaptureOptions {
  onChunk(pcm16Base64: string): void;
  onLevel?(level: number): void;
  onError?(message: string): void;
  chunkSamples?: number;
}

export class LiveMicrophoneCapture {
  private stream: MediaStream | undefined;
  private context: AudioContext | undefined;
  private sourceNode: MediaStreamAudioSourceNode | undefined;
  private processor: ScriptProcessorNode | undefined;
  private silentGain: GainNode | undefined;
  private pending: number[] = [];
  private active = false;

  constructor(private readonly options: LiveMicrophoneCaptureOptions) {}

  isActive(): boolean {
    return this.active;
  }

  async start(): Promise<void> {
    if (this.active) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("当前浏览器环境不支持麦克风采集");
    }
    if (typeof AudioContext === "undefined") {
      throw new Error("当前环境不支持 Web Audio 采集");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    const ctx = new AudioContext();
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => undefined);
    }
    const sourceNode = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    const targetChunkSamples = Math.max(800, this.options.chunkSamples ?? 1600);
    this.pending = [];

    processor.onaudioprocess = (event) => {
      if (!this.active) return;
      const input = event.inputBuffer.getChannelData(0);
      if (this.options.onLevel) {
        let sumSq = 0;
        for (let i = 0; i < input.length; i += 1) {
          const v = input[i] ?? 0;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, input.length));
        this.options.onLevel(Math.min(1, rms * 5));
      }
      const pcm = downsampleFloat32ToPcm16(input, ctx.sampleRate, 16000);
      for (let i = 0; i < pcm.length; i += 1) {
        this.pending.push(pcm[i] ?? 0);
      }
      while (this.pending.length >= targetChunkSamples) {
        const chunkValues = this.pending.splice(0, targetChunkSamples);
        const chunk = Int16Array.from(chunkValues);
        const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        this.options.onChunk(encodeBytesToBase64(bytes));
      }
    };

    sourceNode.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);

    this.stream = stream;
    this.context = ctx;
    this.sourceNode = sourceNode;
    this.processor = processor;
    this.silentGain = silentGain;
    this.active = true;
  }

  stop(): void {
    this.active = false;
    this.pending = [];
    this.options.onLevel?.(0);
    try {
      this.processor?.disconnect();
      if (this.processor) this.processor.onaudioprocess = null;
    } catch {
      // Ignore disconnect errors during teardown.
    }
    try {
      this.sourceNode?.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    try {
      this.silentGain?.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore already-ended tracks.
        }
      }
    }
    const ctx = this.context;
    this.stream = undefined;
    this.context = undefined;
    this.sourceNode = undefined;
    this.processor = undefined;
    this.silentGain = undefined;
    if (ctx && ctx.state !== "closed") {
      void ctx.close().catch(() => undefined);
    }
  }
}
