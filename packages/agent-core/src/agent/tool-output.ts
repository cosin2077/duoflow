import type { ToolOutputTrust } from "@web-assist/contracts";

import { stringifyUntrustedEnvelope } from "./prompt-envelope";

export * from "./prompt-envelope";

export interface ToolOutputProjection {
  tool: string;
  trust: ToolOutputTrust;
  observation: string;
}

export function projectToolOutput({ tool, trust, observation }: ToolOutputProjection): string {
  if (trust === "trusted-status") return observation;
  return stringifyUntrustedEnvelope(trust, observation, { tool });
}
