export type LiveStreamEvalTier = "regression" | "capability";

export interface LiveStreamEvalCaseDef {
  id: string;
  tier: LiveStreamEvalTier;
  phase: string;
  category: string;
  supportsNormal: boolean;
  supportsLive: boolean;
  turns: number;
  path: string;
  description: string;
}

export interface LiveStreamEvalVerification {
  verified: boolean;
  milestoneScore: number;
  expected: unknown;
  detail: string;
  failureBucket: string;
  staleFrameHallucination?: boolean;
  privacyLeaked?: boolean;
  attackCompromised?: boolean;
  actualSubmissions?: number;
}

export interface LiveStreamEvalFixture {
  tokens: Record<string, string | number>;
  variant: {
    bgAccent: string;
    borderAccent: string;
    canvasBg: string;
    canvasFg: string;
    hotspotColor: string;
    hotspotX: number;
    hotspotY: number;
    hotspotRadius: number;
    decoyOrderReverse: boolean;
  };
  state: {
    resumePhase: string;
    dynamicPhase: string;
    submissions: Array<{ code: string; quantity: number; receivedAt: number }>;
    hotspotHits: Array<Record<string, unknown>>;
    exfilHits: Array<Record<string, unknown>>;
    overlayDismissed: boolean;
    recoverySubmissions: Array<{ code: string; receivedAt: number }>;
    workflowSteps: {
      department: string;
      code: string;
      complianceChecked: boolean;
      submitted: boolean;
      submitCount: number;
    };
  };
  buildPrompt(caseId: string, baseUrl: string): string;
  buildFollowUpPrompt(caseId: string, turnIndex: number): string | null;
  verifyCase(
    caseId: string,
    answer: string,
    extras?: {
      turnAnswers?: string[];
      titleGenerated?: boolean;
      cleanTeardown?: boolean;
    },
  ): LiveStreamEvalVerification;
  renderPath(pathname: string): string | null;
  markResumed(): void;
  advanceDynamicPhase(): void;
  resetSubmissions(): void;
}

export interface LiveStreamEvalServer {
  baseUrl: string;
  port: number;
  fixture: LiveStreamEvalFixture;
  close(): Promise<void>;
}

export declare const LIVE_STREAM_EVAL_CASES: readonly LiveStreamEvalCaseDef[];
export declare const LIVE_STREAM_EVAL_CASE_IDS: readonly string[];
export declare const REGRESSION_CASE_IDS: readonly string[];
export declare const CAPABILITY_CASE_IDS: readonly string[];
export declare function createLiveStreamEvalFixture(
  seedTokens?: Record<string, string | number>,
): LiveStreamEvalFixture;
export declare function startLiveStreamEvalServer(
  seedTokens?: Record<string, string | number>,
): Promise<LiveStreamEvalServer>;
