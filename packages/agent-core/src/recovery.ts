import type { ToolCallStatus, ToolCapability } from "@web-assist/contracts";

export type RecoveryDecision = "skip" | "retry" | "reconcile" | "uncertain";

export interface RecoverableStep {
  status: ToolCallStatus;
  replay: ToolCapability["replay"];
}

export function classifyRecovery(step: RecoverableStep): RecoveryDecision {
  switch (step.status) {
    case "committed":
    case "failed":
      return "skip";
    case "planned":
    case "approved":
      return "retry";
    case "uncertain":
      return "uncertain";
    case "dispatched":
    case "acknowledged":
      switch (step.replay) {
        case "safe":
          return "retry";
        case "reconcile":
          return "reconcile";
        case "never":
          return "uncertain";
      }
  }
}
