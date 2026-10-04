export interface AgentEvaluationFixture {
  reset(id: string): void;
  verify(
    id: string,
    evidence?: { downloadedBytes?: Uint8Array },
  ): { caseId: string; passed: boolean | null; assisted: boolean };
  completeHumanStep(): void;
  expectedUploadBytes: Uint8Array;
}
export function startAgentEvaluationServer(): Promise<{
  origin: string;
  frameOrigin: string;
  fixture: AgentEvaluationFixture;
  close(): Promise<void>;
}>;
