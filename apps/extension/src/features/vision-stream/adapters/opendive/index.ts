import type { VisionStreamPlugin } from "@duoflow/agent-core";

import { createOpenDiveObservationAdvisor } from "./advisor";
import { createOpenDiveFastLanePlanner } from "./fast-lane";
import { createOpenDiveGeminiLiveRunner, type LiveWebSocketFactory } from "./live-runner";

export function createOpenDiveVisionPlugin(options?: {
  createWebSocket?: LiveWebSocketFactory;
  fetch?: typeof fetch;
}): VisionStreamPlugin {
  return {
    id: "opendive",
    version: "2.1.0",
    createAdvisor({ frameSource, config }) {
      return createOpenDiveObservationAdvisor({ frameSource, config });
    },
    createFastLane({ frameSource }) {
      return createOpenDiveFastLanePlanner({ frameSource });
    },
    createLiveRunner({ config }) {
      return createOpenDiveGeminiLiveRunner({
        config,
        ...(options?.createWebSocket ? { createWebSocket: options.createWebSocket } : {}),
        ...(options?.fetch ? { fetch: options.fetch } : {}),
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
export { createOpenDiveFastLanePlanner } from "./fast-lane";
export {
  createOpenDiveGeminiLiveRunner,
  isLiveDuplexModel,
  isLiveInteractionsModel,
  normalizeGeminiModelId,
} from "./live-runner";
