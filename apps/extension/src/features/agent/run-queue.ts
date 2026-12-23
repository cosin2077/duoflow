import {
  type ArtifactId,
  type ConversationId,
  createId,
  type QueuedInstruction,
  type QueuedInstructionId,
  QueuedInstructionIdSchema,
  QueuedInstructionSchema,
  type RunId,
  RuntimeTaskSchema,
} from "@duoflow/contracts";

import { type DuoFlowDatabase, QueueClaimRecordSchema } from "../../platform/storage/database";
import { isDeepResearchRequest, stripDeepResearchCommand } from "./research-mode";

export interface QueueClaim {
  instruction: QueuedInstruction;
  claimId: string;
}

export class RunQueueRepository {
  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async enqueue(
    conversationId: ConversationId,
    contentInput: string,
    researchMode?: boolean,
    artifactIds: readonly ArtifactId[] = [],
  ): Promise<QueuedInstruction> {
    return this.enqueueInternal(conversationId, contentInput, researchMode, artifactIds);
  }

  async enqueueRuntimeOccurrence(
    conversationId: ConversationId,
    contentInput: string,
    runtimeTaskId: string,
    scheduledAt: number,
  ): Promise<boolean> {
    const enableResearchMode = isDeepResearchRequest(contentInput);
    const content =
      stripDeepResearchCommand(contentInput) ||
      (enableResearchMode ? "请先询问我本次研究的主题，不要猜测。" : "");
    return this.database.transaction(
      "rw",
      this.database.queuedInstructions,
      this.database.runtimeTasks,
      async () => {
        const storedTask = await this.database.runtimeTasks.get(runtimeTaskId);
        if (storedTask === undefined) throw new Error("Runtime task not found");
        const task = RuntimeTaskSchema.parse(storedTask);
        if (
          task.lastQueuedOccurrenceAt !== undefined &&
          scheduledAt <= task.lastQueuedOccurrenceAt
        ) {
          return false;
        }

        const existing = await this.list(conversationId);
        const timestamp = this.now();
        const instruction = QueuedInstructionSchema.parse({
          id: QueuedInstructionIdSchema.parse(createId("queue")),
          conversationId,
          content,
          ...(enableResearchMode ? { researchMode: true } : {}),
          position: existing.length,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        await this.database.queuedInstructions.add(instruction);
        await this.database.runtimeTasks.put(
          RuntimeTaskSchema.parse({
            ...task,
            lastQueuedOccurrenceAt: scheduledAt,
            updatedAt: timestamp,
          }),
        );
        return true;
      },
    );
  }

  private async enqueueInternal(
    conversationId: ConversationId,
    contentInput: string,
    researchMode?: boolean,
    artifactIds: readonly ArtifactId[] = [],
  ): Promise<QueuedInstruction> {
    const enableResearchMode = researchMode === true || isDeepResearchRequest(contentInput);
    const content =
      stripDeepResearchCommand(contentInput) ||
      (enableResearchMode ? "请先询问我本次研究的主题，不要猜测。" : "");
    return this.database.transaction("rw", this.database.queuedInstructions, async () => {
      const existing = await this.list(conversationId);
      const timestamp = this.now();
      const instruction = QueuedInstructionSchema.parse({
        id: QueuedInstructionIdSchema.parse(createId("queue")),
        conversationId,
        content,
        ...(enableResearchMode ? { researchMode: true } : {}),
        ...(artifactIds.length === 0 ? {} : { artifactIds: [...artifactIds] }),
        position: existing.length,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      await this.database.queuedInstructions.add(instruction);
      return instruction;
    });
  }

  async list(conversationId: ConversationId): Promise<QueuedInstruction[]> {
    const stored = await this.database.queuedInstructions
      .where("conversationId")
      .equals(conversationId)
      .sortBy("position");
    return stored.map((instruction) => QueuedInstructionSchema.parse(instruction));
  }

  async listPending(conversationId: ConversationId): Promise<QueuedInstruction[]> {
    const [instructions, claim] = await Promise.all([
      this.list(conversationId),
      this.database.queueClaims.get(conversationId),
    ]);
    return claim
      ? instructions.filter((instruction) => instruction.id !== claim.instructionId)
      : instructions;
  }

  async update(
    id: QueuedInstructionId,
    contentInput: string,
    researchMode?: boolean,
  ): Promise<QueuedInstruction> {
    return this.database.transaction(
      "rw",
      this.database.queuedInstructions,
      this.database.queueClaims,
      async () => {
        const current = await this.database.queuedInstructions.get(id);
        if (!current) throw new Error("Queued instruction not found");
        const claim = await this.database.queueClaims.get(current.conversationId);
        if (claim?.instructionId === id) {
          throw new Error("Queued instruction is currently being dispatched");
        }
        const enableResearchMode =
          isDeepResearchRequest(contentInput) ||
          researchMode === true ||
          (researchMode === undefined && current.researchMode === true);
        const content =
          stripDeepResearchCommand(contentInput) ||
          (enableResearchMode ? "请先询问我本次研究的主题，不要猜测。" : "");
        const instruction = QueuedInstructionSchema.parse({
          ...current,
          content,
          ...(researchMode !== undefined || isDeepResearchRequest(contentInput)
            ? { researchMode: enableResearchMode }
            : current.researchMode === true
              ? { researchMode: true }
              : {}),
          updatedAt: this.now(),
        });
        await this.database.queuedInstructions.put(instruction);
        return instruction;
      },
    );
  }

  async remove(id: QueuedInstructionId): Promise<void> {
    await this.database.transaction(
      "rw",
      this.database.queuedInstructions,
      this.database.queueClaims,
      async () => {
        const current = await this.database.queuedInstructions.get(id);
        if (!current) return;
        const claim = await this.database.queueClaims.get(current.conversationId);
        if (claim?.instructionId === id) return;
        await this.database.queuedInstructions.delete(id);
        await this.compact(current.conversationId);
      },
    );
  }

  async reorder(
    conversationId: ConversationId,
    orderedIds: readonly QueuedInstructionId[],
  ): Promise<QueuedInstruction[]> {
    return this.database.transaction(
      "rw",
      this.database.queuedInstructions,
      this.database.queueClaims,
      async () => {
        const current = await this.list(conversationId);
        const byId = new Map(current.map((instruction) => [instruction.id, instruction]));
        const claim = await this.database.queueClaims.get(conversationId);
        const claimedId = claim?.instructionId;
        const pending =
          claimedId === undefined ? current : current.filter(({ id }) => id !== claimedId);
        const pendingIds = new Set(pending.map(({ id }) => id));
        const fullOrder = orderedIds.length === current.length;
        const pendingOrder = orderedIds.length === pending.length;
        if (
          (!fullOrder && !pendingOrder) ||
          new Set(orderedIds).size !== orderedIds.length ||
          orderedIds.some((id) => !byId.has(id)) ||
          (pendingOrder && orderedIds.some((id) => !pendingIds.has(id)))
        ) {
          throw new Error("Queue order must contain every instruction exactly once");
        }
        const pendingOrderIds = [...orderedIds];
        const order = fullOrder
          ? pendingOrderIds
          : current
              .map((instruction) => {
                if (instruction.id === claimedId) return instruction.id;
                return pendingOrderIds.shift();
              })
              .filter((id): id is QueuedInstructionId => id !== undefined);
        const updated = order.map((id, position) =>
          QueuedInstructionSchema.parse({
            ...byId.get(id),
            position,
            updatedAt: this.now(),
          }),
        );
        await this.database.queuedInstructions.bulkPut(updated);
        return updated;
      },
    );
  }

  async takeNext(conversationId: ConversationId): Promise<QueuedInstruction | undefined> {
    return this.database.transaction("rw", this.database.queuedInstructions, async () => {
      const [next] = await this.list(conversationId);
      if (!next) return undefined;
      await this.database.queuedInstructions.delete(next.id);
      await this.compact(conversationId);
      return next;
    });
  }

  async claimNext(
    conversationId: ConversationId,
    claimId: string,
  ): Promise<QueueClaim | undefined> {
    return this.database.transaction(
      "rw",
      this.database.queuedInstructions,
      this.database.queueClaims,
      async () => {
        if (await this.database.queueClaims.get(conversationId)) return undefined;
        const [instruction] = await this.list(conversationId);
        if (!instruction) return undefined;
        await this.database.queueClaims.put(
          QueueClaimRecordSchema.parse({
            conversationId,
            instructionId: instruction.id,
            claimId,
            claimedAt: this.now(),
          }),
        );
        return { instruction, claimId };
      },
    );
  }

  async completeClaim(
    conversationId: ConversationId,
    instructionId: QueuedInstructionId,
    claimId: string,
  ): Promise<boolean> {
    return this.database.transaction(
      "rw",
      this.database.queuedInstructions,
      this.database.queueClaims,
      async () => {
        const claim = await this.database.queueClaims.get(conversationId);
        if (!claim || claim.claimId !== claimId || claim.instructionId !== instructionId) {
          return false;
        }
        await this.database.queuedInstructions.delete(instructionId);
        await this.database.queueClaims.delete(conversationId);
        await this.compact(conversationId);
        return true;
      },
    );
  }

  async bindClaim(
    conversationId: ConversationId,
    instructionId: QueuedInstructionId,
    claimId: string,
    ownerRunId: RunId,
  ): Promise<boolean> {
    return this.database.transaction("rw", this.database.queueClaims, async () => {
      const claim = await this.database.queueClaims.get(conversationId);
      if (!claim || claim.claimId !== claimId || claim.instructionId !== instructionId)
        return false;
      await this.database.queueClaims.put({ ...claim, ownerRunId });
      return true;
    });
  }

  async finishClaimForRun(runId: RunId, succeeded: boolean): Promise<void> {
    const claims = await this.database.queueClaims.where("ownerRunId").equals(runId).toArray();
    for (const claim of claims) {
      if (succeeded) {
        await this.completeClaim(claim.conversationId, claim.instructionId, claim.claimId);
      } else {
        await this.releaseClaim(claim.conversationId, claim.instructionId, claim.claimId);
      }
    }
  }

  async releaseClaim(
    conversationId: ConversationId,
    instructionId: QueuedInstructionId,
    claimId: string,
  ): Promise<boolean> {
    return this.database.transaction("rw", this.database.queueClaims, async () => {
      const claim = await this.database.queueClaims.get(conversationId);
      if (!claim || claim.claimId !== claimId || claim.instructionId !== instructionId)
        return false;
      await this.database.queueClaims.delete(conversationId);
      return true;
    });
  }

  async recoverClaims(): Promise<void> {
    const claims = await this.database.queueClaims.toArray();
    for (const claim of claims) {
      if (!claim.ownerRunId) {
        await this.database.queueClaims.delete(claim.conversationId);
        continue;
      }
      const run = await this.database.runs.get(claim.ownerRunId);
      if (!run) {
        await this.releaseClaim(claim.conversationId, claim.instructionId, claim.claimId);
        continue;
      }
      const active = !["completed", "failed", "aborted"].includes(run.status);
      if (active) continue;
      // Once the continuation run was persisted, the queued prompt was already committed to the
      // conversation transcript; never resurrect it back into the pending queue on abort/failure.
      await this.completeClaim(claim.conversationId, claim.instructionId, claim.claimId);
    }
  }

  async restore(instructionInput: QueuedInstruction): Promise<QueuedInstruction> {
    const instruction = QueuedInstructionSchema.parse(instructionInput);
    return this.database.transaction("rw", this.database.queuedInstructions, async () => {
      const existing = await this.database.queuedInstructions.get(instruction.id);
      if (existing) return QueuedInstructionSchema.parse(existing);
      const timestamp = this.now();
      const shifted = (await this.list(instruction.conversationId)).map((current) =>
        QueuedInstructionSchema.parse({
          ...current,
          position: current.position + 1,
          updatedAt: timestamp,
        }),
      );
      const restored = QueuedInstructionSchema.parse({
        ...instruction,
        position: 0,
        updatedAt: timestamp,
      });
      if (shifted.length > 0) await this.database.queuedInstructions.bulkPut(shifted);
      await this.database.queuedInstructions.put(restored);
      return restored;
    });
  }

  private async compact(conversationId: ConversationId): Promise<void> {
    const current = await this.list(conversationId);
    const updated = current.map((instruction, position) =>
      QueuedInstructionSchema.parse({ ...instruction, position }),
    );
    if (updated.length > 0) await this.database.queuedInstructions.bulkPut(updated);
  }
}
