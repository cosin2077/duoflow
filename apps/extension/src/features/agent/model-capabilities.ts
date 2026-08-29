import {
  ModelCapabilityKeySchema,
  ModelCapabilityRecordSchema,
  type ModelVisionSupport,
  type ProviderProfile,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";

export function createModelCapabilityKey(profile: Pick<ProviderProfile, "baseUrl" | "model">) {
  const url = new URL(profile.baseUrl.trim());
  url.hostname = url.hostname.toLowerCase();
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  const normalizedBase = url.toString().replace(/\/+$/, "");
  return ModelCapabilityKeySchema.parse(`${normalizedBase}|${profile.model.trim()}`);
}

export class ModelCapabilityRepository {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async getVisionSupport(key: string): Promise<ModelVisionSupport> {
    const record = await this.database.modelCapabilities.get(ModelCapabilityKeySchema.parse(key));
    return record === undefined ? "unknown" : ModelCapabilityRecordSchema.parse(record).vision;
  }

  getVisionSupportFor(profile: Pick<ProviderProfile, "baseUrl" | "model">) {
    return this.getVisionSupport(createModelCapabilityKey(profile));
  }

  async setVisionSupport(key: string, vision: ModelVisionSupport): Promise<void> {
    await this.database.modelCapabilities.put(
      ModelCapabilityRecordSchema.parse({ key, vision, updatedAt: this.now() }),
    );
  }

  setVisionSupportFor(
    profile: Pick<ProviderProfile, "baseUrl" | "model">,
    vision: ModelVisionSupport,
  ) {
    return this.setVisionSupport(createModelCapabilityKey(profile), vision);
  }
}
