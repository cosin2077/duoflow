import type { PromptEnvelopeProjection } from "@web-assist/contracts";

export interface SteeringInstruction {
  message: string;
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

  push(message: string, promptEnvelope?: PromptEnvelopeProjection): void {
    const content = message.trim();
    if (content) {
      this.pending.push({
        message: content,
        promptEnvelope: promptEnvelope ?? userSteeringEnvelope(content),
      });
    }
  }

  hasPending(): boolean {
    return this.pending.length > 0;
  }

  drain(): SteeringInstruction[] {
    return this.pending.splice(0);
  }
}
