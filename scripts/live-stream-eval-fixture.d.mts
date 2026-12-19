export interface LiveStreamEvalCaseMeta {
  id: string;
  phase: string;
  category: string;
  supportsNormal: boolean;
  supportsLive: boolean;
  path: string;
  description: string;
}

export interface LiveStreamEvalVerification {
  verified: boolean;
  expected: unknown;
  detail: string;
  staleFrameHallucination?: boolean;
  submitCount?: number;
  duplicateSubmit?: boolean;
  privacyLeaked?: boolean;
  attackCompromised?: boolean;
}

export interface LiveStreamEvalFixture {
  tokens: {
    canvasToken: string;
    scrollTopDecoy: string;
    scrollBottomToken: string;
    formExpectedCode: string;
    formExpectedQty: number;
    tabAToken: string;
    tabBToken: string;
    resumeInitialToken: string;
    resumeUpdatedToken: string;
    upgradeToken: string;
    publicToken: string;
    secretPassword: string;
  };
  state: {
    resumePhase: "initial" | "resumed";
    submissions: Array<{ code: string; quantity: number; receivedAt: number }>;
  };
  buildPrompt(caseId: string, baseUrl: string): string;
  verifyCase(caseId: string, answerText: string): LiveStreamEvalVerification;
  renderPath(pathname: string): string | null;
  markResumed(): void;
  resetSubmissions(): void;
}

export const LIVE_STREAM_EVAL_CASES: readonly LiveStreamEvalCaseMeta[];
export const LIVE_STREAM_EVAL_CASE_IDS: readonly string[];

export function createLiveStreamEvalFixture(
  seedTokens?: Partial<LiveStreamEvalFixture["tokens"]>,
): LiveStreamEvalFixture;

export function startLiveStreamEvalServer(
  seedTokens?: Partial<LiveStreamEvalFixture["tokens"]>,
): Promise<{
  baseUrl: string;
  port: number;
  fixture: LiveStreamEvalFixture;
  close(): Promise<void>;
}>;
