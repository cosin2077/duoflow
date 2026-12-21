import { ArtifactIdSchema, createId, domainError } from "@duoflow/contracts";

import {
  type DuoFlowDatabase,
  type StoredArtifact,
  StoredArtifactSchema,
} from "../../platform/storage/database";
import { ArtifactRepository } from "../../platform/storage/repositories";
import { isPdfAttachment, type PdfReader } from "../pdf/attachment";
import { readBlobBytes } from "./blob-bytes";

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

export class ArtifactService {
  private readonly repository: ArtifactRepository;

  constructor(
    database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
    private readonly readPdf?: PdfReader,
  ) {
    this.repository = new ArtifactRepository(database);
  }

  async create(input: CreateArtifactInput, signal?: AbortSignal): Promise<StoredArtifact> {
    signal?.throwIfAborted();
    if (input.blob.type && input.blob.type !== input.mimeType) {
      throw domainError("INVALID_MESSAGE", "Artifact MIME type does not match its blob");
    }
    const sha256 = toHex(
      await crypto.subtle.digest("SHA-256", new Uint8Array(await readBlobBytes(input.blob))),
    );
    signal?.throwIfAborted();
    const pdf =
      input.kind === "file" && this.readPdf && isPdfAttachment(input)
        ? (await this.readPdf({ blob: input.blob, sha256 }, signal)).status
        : undefined;
    const artifact = StoredArtifactSchema.parse({
      ...(pdf ? { pdf } : {}),
      id: ArtifactIdSchema.parse(createId("artifact")),
      kind: input.kind,
      mimeType: input.mimeType,
      ...(input.name === undefined ? {} : { name: input.name }),
      size: input.blob.size,
      sha256,
      createdAt: this.now(),
    });
    return this.repository.put(
      artifact,
      {
        sha256,
        size: input.blob.size,
        blob: input.blob,
      },
      signal,
    );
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

  discard(id: StoredArtifact["id"]): Promise<boolean> {
    return this.repository.discard(id);
  }
}
