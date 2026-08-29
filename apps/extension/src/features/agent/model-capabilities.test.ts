import "fake-indexeddb/auto";

import { ProviderProfileSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { createModelCapabilityKey, ModelCapabilityRepository } from "./model-capabilities";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function database() {
  const value = new WebAssistDatabase(`model-capabilities-${crypto.randomUUID()}`);
  databases.push(value);
  return value;
}

const profile = ProviderProfileSchema.parse({
  id: "primary",
  name: "Primary",
  kind: "openai-compatible",
  baseUrl: "https://API.example.test/v1///",
  model: " vision-agent ",
});

describe("ModelCapabilityRepository", () => {
  it("normalizes the API base and model into a stable capability key", () => {
    expect(createModelCapabilityKey(profile)).toBe("https://api.example.test/v1|vision-agent");
  });

  it("persists vision support across repository reconstruction", async () => {
    const storage = database();
    const key = createModelCapabilityKey(profile);
    await new ModelCapabilityRepository(storage).setVisionSupport(key, "unsupported");

    await expect(new ModelCapabilityRepository(storage).getVisionSupport(key)).resolves.toBe(
      "unsupported",
    );
  });

  it("isolates capability state by both API base and model", async () => {
    const storage = database();
    const repository = new ModelCapabilityRepository(storage);
    await repository.setVisionSupport(createModelCapabilityKey(profile), "unsupported");

    const otherModel = createModelCapabilityKey({ ...profile, model: "other-model" });
    const otherBase = createModelCapabilityKey({
      ...profile,
      baseUrl: "https://other.example.test/v1",
    });
    await expect(repository.getVisionSupport(otherModel)).resolves.toBe("unknown");
    await expect(repository.getVisionSupport(otherBase)).resolves.toBe("unknown");
  });
});
