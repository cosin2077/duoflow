export interface AgentEvaluationFixture {
  reset(id: string): void;
  verify(
    id: string,
    evidence?: { downloadedBytes?: Uint8Array; readAnswer?: string },
  ): { caseId: string; passed: boolean | null; assisted: boolean };
  completeHumanStep(): void;
  expectedUploadBytes: Uint8Array;
}
export function startAgentEvaluationServer(options?: { randomizedAnswer?: boolean }): Promise<{
  origin: string;
  frameOrigin: string;
  fixture: AgentEvaluationFixture;
  close(): Promise<void>;
}>;
