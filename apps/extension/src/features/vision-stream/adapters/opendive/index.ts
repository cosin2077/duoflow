import type { VisionStreamPlugin } from "@duoflow/agent-core";
import type { Frame } from "@opendive/stream";

import { createOpenDiveObservationAdvisor } from "./advisor";
import { createOpenDiveFastLanePlanner } from "./fast-lane";
import { createOpenDiveGeminiLiveRunner, type LiveWebSocketFactory } from "./live-runner";
import { createOpenDiveDuplexSidecar, type FrameToPixelsDecoder } from "./sidecar";

export function createOpenDiveVisionPlugin(options?: {
  createWebSocket?: LiveWebSocketFactory;
  fetch?: typeof fetch;
  encode?: (frame: Frame) => Promise<Blob>;
  decodeFrameToPixels?: FrameToPixelsDecoder;
  turnTimeoutMs?: number;
  idleCloseMs?: number;
}): VisionStreamPlugin {
  return {
    id: "opendive",
    version: "2.2.0",
    createAdvisor({ frameSource, config }) {
      return createOpenDiveObservationAdvisor({ frameSource, config });
    },
    createFastLane({ frameSource }) {
      return createOpenDiveFastLanePlanner({ frameSource });
    },
    createLiveRunner({ config, profiles }) {
      return createOpenDiveGeminiLiveRunner({
        config,
        ...(profiles ? { profiles } : {}),
        ...(options?.createWebSocket ? { createWebSocket: options.createWebSocket } : {}),
        ...(options?.fetch ? { fetch: options.fetch } : {}),
      });
    },
    createSidecar({ frameSource, config, profiles }) {
      return createOpenDiveDuplexSidecar({
        frameSource,
        config,
        ...(profiles ? { profiles } : {}),
        ...(options?.createWebSocket ? { createWebSocket: options.createWebSocket } : {}),
        ...(options?.fetch ? { fetch: options.fetch } : {}),
        ...(options?.encode ? { encode: options.encode } : {}),
        ...(options?.decodeFrameToPixels
          ? { decodeFrameToPixels: options.decodeFrameToPixels }
          : {}),
        ...(options?.turnTimeoutMs !== undefined ? { turnTimeoutMs: options.turnTimeoutMs } : {}),
        ...(options?.idleCloseMs !== undefined ? { idleCloseMs: options.idleCloseMs } : {}),
      });
    },
  };
}

export const openDiveVisionPlugin: VisionStreamPlugin = createOpenDiveVisionPlugin();

export {
  createOpenDiveObservationAdvisor,
  decideOpenDiveObservation,
  HYBRID_VISION_PROMPT_SECTION,
  LIVE_VISION_PROMPT_SECTION,
} from "./advisor";
export {
  type DemonstrationDraft,
  DemonstrationDraftSchema,
  type DemonstrationStepDraft,
  DemonstrationStepDraftSchema,
  formatDemonstrationDraftBlueprint,
  type LearnFromDemonstrationDeps,
  type LearnFromDemonstrationInput,
  type LearnFromDemonstrationResult,
  learnFromDemonstration,
  type MaskedDemonstrationFrameSample,
  SUBMIT_DEMONSTRATION_TOOL,
  SUBMIT_DEMONSTRATION_TOOL_NAME,
} from "./demo-learning";
export {
  checkManualLiveReadiness,
  type ManualLiveReadinessReason,
  type ManualLiveReadinessResult,
  type ResolvedDuplexVisionCredentials,
  resolveDuplexVisionCredentials,
  validateDuoFlowDuplexVision,
} from "./duplex-config";
export { createOpenDiveFastLanePlanner } from "./fast-lane";
export {
  createOpenDiveGeminiLiveRunner,
  isLiveDuplexModel,
  isLiveInteractionsModel,
  normalizeGeminiModelId,
} from "./live-runner";
export {
  createOpenDiveDuplexSidecar,
  type FrameToPixelsDecoder,
  type OpenDiveDuplexSidecarDeps,
  SIDECAR_VISION_PROMPT_HINT,
} from "./sidecar";
