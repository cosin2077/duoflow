import type { ArtifactId, PromptEnvelopeProjection } from "@duoflow/contracts";

/** Text used when a user steers with attachments but no instruction. */
export const ATTACHMENT_ONLY_INSTRUCTION = "请分析这些附件";

export interface SteeringInstruction {
  message: string;
  artifactIds: ArtifactId[];
  promptEnvelope: PromptEnvelopeProjection;
}

const userSteeringEnvelope = (message: string): PromptEnvelopeProjection => ({
  kind: "control",
  source: "user-steer",
  trust: "user",
  payload: {
    type: "steer",
    message,
    instruction: "用户在任务中途插话，请立即以此为准调整当前任务方向并优先响应",
  },
  meta: { ephemeral: true },
});

export class SteeringQueue {
  private readonly pending: SteeringInstruction[] = [];
  private readonly interruptListeners = new Set<() => void>();

  push(
    message: string,
    promptEnvelope?: PromptEnvelopeProjection,
    artifactIds: readonly ArtifactId[] = [],
  ): void {
    const trimmed = message.trim();
    // A steering message may now carry files on its own; only drop it when it has neither.
    if (!trimmed && artifactIds.length === 0) return;
    const content = trimmed || ATTACHMENT_ONLY_INSTRUCTION;
    this.pending.push({
      message: content,
      artifactIds: [...artifactIds],
      promptEnvelope: promptEnvelope ?? userSteeringEnvelope(content),
    });
  }

  hasPending(): boolean {
    return this.pending.length > 0;
  }

  drain(): SteeringInstruction[] {
    return this.pending.splice(0);
  }

  /**
   * Request immediate interruption of an in-flight model stream so queued steering
   * instructions can be drained on the very next turn instead of waiting for a
   * long reasoning/planning response to finish.
   */
  requestInterrupt(): boolean {
    if (this.pending.length === 0 || this.interruptListeners.size === 0) return false;
    for (const listener of [...this.interruptListeners]) {
      listener();
    }
    return true;
  }

  onInterrupt(listener: () => void): () => void {
    this.interruptListeners.add(listener);
    return () => {
      this.interruptListeners.delete(listener);
    };
  }
}
