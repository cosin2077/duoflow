import { ArtifactIdSchema } from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";
import { type StoredArtifact, StoredArtifactSchema } from "../../platform/storage/database";
import type { ResolvedArtifact } from "./service";

function encodeBytes(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 32_768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export interface ArtifactSource {
  create(file: File): Promise<StoredArtifact>;
  list(): Promise<StoredArtifact[]>;
  get(id: string): Promise<ResolvedArtifact>;
}

export const chromeArtifactSource: ArtifactSource = {
  async create(file) {
    return StoredArtifactSchema.parse(
      await createChromeRpcClient().call("artifact.create", {
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        base64: encodeBytes(new Uint8Array(await file.arrayBuffer())),
      }),
    );
  },
  async list() {
    return StoredArtifactSchema.array().parse(
      await createChromeRpcClient().call("artifact.list", {}),
    );
  },
  async get(id) {
    const result = await createChromeRpcClient().call<{ artifact: unknown; base64: string }>(
      "artifact.get",
      { id: ArtifactIdSchema.parse(id) },
    );
    const artifact = StoredArtifactSchema.parse(result.artifact);
    return {
      ...artifact,
      blob: new Blob([decodeBase64(result.base64)], { type: artifact.mimeType }),
    };
  },
};
