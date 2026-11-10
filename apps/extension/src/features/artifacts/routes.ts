import { ArtifactIdSchema, domainError } from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import { MAX_USER_ATTACHMENT_BASE64_CHARS } from "./limits";
import type { ArtifactService } from "./service";

const Base64Schema = z
  .string()
  .max(MAX_USER_ATTACHMENT_BASE64_CHARS)
  .refine((value) => {
    try {
      atob(value);
      return true;
    } catch {
      return false;
    }
  }, "Invalid base64");

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function encodeBlob(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunkSize = 32_768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function registerArtifactRoutes<T extends RpcRouter>(
  router: T,
  artifacts: Pick<ArtifactService, "create" | "get" | "list">,
  downloads?: { download(blob: Blob, filename: string): Promise<number> },
): T {
  return router
    .register(
      "artifact.create",
      z
        .object({
          name: z.string().min(1).max(255),
          mimeType: z.string().min(1).max(255),
          base64: Base64Schema,
        })
        .strict(),
      ({ name, mimeType, base64 }) =>
        artifacts.create({
          kind: "file",
          name,
          mimeType,
          blob: new Blob([decodeBase64(base64)], { type: mimeType }),
        }),
    )
    .register("artifact.list", z.object({}).strict(), () => artifacts.list())
    .register("artifact.download", z.object({ id: ArtifactIdSchema }).strict(), async ({ id }) => {
      if (!downloads) throw domainError("INTERNAL", "Download service unavailable");
      const artifact = await artifacts.get(id);
      if (!artifact) throw domainError("NOT_FOUND", "Artifact not found");
      return {
        downloadId: await downloads.download(artifact.blob, artifact.name ?? "web-assist-artifact"),
      };
    })
    .register("artifact.get", z.object({ id: ArtifactIdSchema }).strict(), async ({ id }) => {
      const artifact = await artifacts.get(id);
      if (!artifact) throw domainError("NOT_FOUND", "Artifact not found");
      const { blob, ...metadata } = artifact;
      return { artifact: metadata, base64: await encodeBlob(blob) };
    });
}
