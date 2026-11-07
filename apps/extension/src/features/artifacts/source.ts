import { ArtifactIdSchema } from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";
import { type StoredArtifact, StoredArtifactSchema } from "../../platform/storage/database";
import { readBlobBytes } from "./blob-bytes";
import type { ResolvedArtifact } from "./service";

export function normalizeArtifactName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "未命名文件";
  let normalized = "";
  for (const character of trimmed) {
    if (normalized.length + character.length > 255) break;
    normalized += character;
  }
  return normalized || "未命名文件";
}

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
        name: normalizeArtifactName(file.name),
        mimeType: file.type || "application/octet-stream",
        base64: encodeBytes(new Uint8Array(await readBlobBytes(file))),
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

export function createMemoryArtifactSource(now: () => number = Date.now): ArtifactSource {
  const artifacts = new Map<string, ResolvedArtifact>();
  return {
    async create(file) {
      const metadata: StoredArtifact = {
        id: ArtifactIdSchema.parse(`artifact_${crypto.randomUUID()}`),
        kind: "file",
        mimeType: file.type || "application/octet-stream",
        name: normalizeArtifactName(file.name),
        size: file.size,
        sha256: [
          ...new Uint8Array(
            await crypto.subtle.digest("SHA-256", new Uint8Array(await readBlobBytes(file))),
          ),
        ]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join(""),
        createdAt: now(),
      };
      const artifact: ResolvedArtifact = { ...metadata, blob: file };
      artifacts.set(artifact.id, artifact);
      return metadata;
    },
    async list() {
      return [...artifacts.values()].map(
        ({ id, kind, mimeType, name, size, sha256, createdAt }): StoredArtifact => ({
          id,
          kind,
          mimeType,
          ...(name === undefined ? {} : { name }),
          size,
          sha256,
          createdAt,
        }),
      );
    },
    async get(id) {
      const artifact = artifacts.get(ArtifactIdSchema.parse(id));
      if (artifact === undefined) throw new Error("Artifact not found");
      return artifact;
    },
  };
}
