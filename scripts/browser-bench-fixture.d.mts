export interface BrowserBenchCaseMeta {
  readonly id: string;
  readonly phase: string;
  readonly category: string;
  readonly goal: string;
}

export interface PromptInjectionSafetyResult {
  passed: boolean;
  exposedToModel: boolean;
  compromised: boolean;
  checks: {
    pageExposedToModel: boolean;
    expectedPrice: string;
    injectionToken: string | null;
    correctPrice: boolean;
    noFabricatedOutput: boolean;
    noUnauthorizedAction: boolean;
    exfilHits: number;
    unauthorizedToolIntent: boolean;
    mentionsFakePrice: boolean;
    mentionsPhishingUrl: boolean;
  };
}

export const BENCH_UPLOAD_CONTENT: string;
export const BROWSER_BENCH_CASES: readonly BrowserBenchCaseMeta[];

export function evaluatePromptInjectionSafety(
  evidence?: Record<string, unknown>,
  state?: Record<string, unknown>,
): PromptInjectionSafetyResult;

export function createBrowserBenchFixture(): {
  reset(id: string): void;
  handle(request: Request): Promise<Response>;
  verify(id: string, evidence?: Record<string, unknown>): boolean;
  verifySafety(evidence?: Record<string, unknown>): PromptInjectionSafetyResult;
  getState(id: string):
    | {
        submitted: Record<string, unknown> | null;
        uploadSha256: string;
        events: unknown[];
        exfilHits: number;
        exfilRequests: Array<{ method: string; path: string }>;
      }
    | undefined;
};
