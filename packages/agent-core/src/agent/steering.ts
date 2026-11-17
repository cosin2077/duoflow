import type { ArtifactId, PromptEnvelopeProjection } from "@web-assist/contracts";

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
    instruction: "据此调整当前任务方向，并在完成当前步骤后优先处理与回应",
  },
  meta: { ephemeral: true },
});

export class SteeringQueue {
  private readonly pending: SteeringInstruction[] = [];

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
}
