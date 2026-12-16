import type { VisionStreamPlugin } from "@duoflow/agent-core";
import { type VisionStreamSettings, VisionStreamSettingsSchema } from "@duoflow/contracts";

export const DEFAULT_VISION_STREAM_SETTINGS: VisionStreamSettings = VisionStreamSettingsSchema.parse(
  {},
);

export function normalizeVisionStreamSettings(
  input?: Partial<VisionStreamSettings>,
): VisionStreamSettings {
  return VisionStreamSettingsSchema.parse(input ?? {});
}

export interface VisionPluginRegistry {
  register(plugin: VisionStreamPlugin): () => void;
  get(id: string): VisionStreamPlugin | undefined;
  list(): readonly VisionStreamPlugin[];
  resolve(settings?: Partial<VisionStreamSettings>): VisionStreamPlugin | undefined;
}

export function createVisionPluginRegistry(): VisionPluginRegistry {
  const plugins = new Map<string, VisionStreamPlugin>();
  return {
    register(plugin) {
      plugins.set(plugin.id, plugin);
      return () => {
        if (plugins.get(plugin.id) === plugin) {
          plugins.delete(plugin.id);
        }
      };
    },
    get(id) {
      return plugins.get(id);
    },
    list() {
      return [...plugins.values()];
    },
    resolve(settings) {
      const normalized = normalizeVisionStreamSettings(settings);
      if (normalized.mode === "off") return undefined;
      return plugins.get(normalized.provider);
    },
  };
}
