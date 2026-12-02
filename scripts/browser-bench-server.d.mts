import type { BrowserBenchFixture } from "./browser-bench-fixture.mjs";

export function startBrowserBenchServer(): Promise<{
  origin: string;
  fixture: BrowserBenchFixture;
  close(): Promise<void>;
}>;
