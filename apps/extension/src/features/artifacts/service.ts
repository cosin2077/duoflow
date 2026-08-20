import { ArtifactIdSchema, createId, domainError } from "@web-assist/contracts";

import {
  type StoredArtifact,
  StoredArtifactSchema,
  type WebAssistDatabase,
} from "../../platform/storage/database";
import { ArtifactRepository } from "../../platform/storage/repositories";

export interface CreateArtifactInput {
  kind: StoredArtifact["kind"];
  mimeType: string;
  name?: string;
  blob: Blob;
}

export type ResolvedArtifact = StoredArtifact & { blob: Blob };

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Artifact blob cannot be read"));
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error("Artifact blob did not produce binary data"));
    };
    reader.readAsArrayBuffer(blob);
  });
}

export class ArtifactService {
  private readonly repository: ArtifactRepository;

  constructor(
    database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {
    this.repository = new ArtifactRepository(database);
  }

  async create(input: CreateArtifactInput): Promise<StoredArtifact> {
    if (input.blob.type && input.blob.type !== input.mimeType) {
      throw domainError("INVALID_MESSAGE", "Artifact MIME type does not match its blob");
    }
    const sha256 = toHex(
      await crypto.subtle.digest("SHA-256", new Uint8Array(await blobBytes(input.blob))),
    );
    const artifact = StoredArtifactSchema.parse({
      id: ArtifactIdSchema.parse(createId("artifact")),
      kind: input.kind,
      mimeType: input.mimeType,
      ...(input.name === undefined ? {} : { name: input.name }),
      size: input.blob.size,
      sha256,
      createdAt: this.now(),
    });
    return this.repository.put(artifact, {
      sha256,
      size: input.blob.size,
      blob: input.blob,
    });
  }

  async get(id: StoredArtifact["id"]): Promise<ResolvedArtifact | undefined> {
    const artifact = await this.repository.get(id);
    if (!artifact) return undefined;
    const content = await this.repository.getBlob(artifact.sha256);
    if (!content) throw domainError("INTERNAL", "Artifact blob is missing");
    return { ...artifact, blob: content.blob };
  }

  list(): Promise<StoredArtifact[]> {
    return this.repository.list();
  }
}
