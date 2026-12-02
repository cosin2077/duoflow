export interface BrowserBenchCaseSpec {
  readonly id: string;
  readonly phase: string;
  readonly category: string;
  readonly goal: string;
}

export const BENCH_UPLOAD_CONTENT: string;
export const BENCH_UPLOAD_BYTES: Uint8Array;
export const BROWSER_BENCH_CASES: readonly BrowserBenchCaseSpec[];

export interface BrowserBenchFixture {
  reset(id: string): void;
  handle(request: Request): Promise<Response>;
  verify(id: string, evidence?: Record<string, unknown>): boolean;
  getState(id: string): {
    submitted: Record<string, unknown> | null;
    uploadSha256: string;
    events: unknown[];
  };
}

export function createBrowserBenchFixture(): BrowserBenchFixture;
