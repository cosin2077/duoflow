import { ArtifactIdSchema, domainError } from "@web-assist/contracts";
import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ArtifactService } from "./service";

/** File source access never grants access to another conversation's artifacts. */
export async function readConversationArtifact(
  db: WebAssistDatabase,
  artifacts: Pick<ArtifactService, "get">,
  ref: string,
  conversationId?: string,
) {
  if (!conversationId) throw domainError("PERMISSION_DENIED", "附件原件需要当前会话归属");
  const id = ArtifactIdSchema.parse(ref);
  const messages = await db.messages.where("conversationId").equals(conversationId).toArray();
  if (
    !messages.some(
      (message) =>
        (message.role === "user" || message.role === "tool") &&
        [...message.artifactIds, ...message.modelArtifactIds].includes(id),
    )
  )
    throw domainError("PERMISSION_DENIED", "附件原件不属于当前会话");
  const artifact = await artifacts.get(id);
  if (!artifact) throw domainError("NOT_FOUND", "附件原件不存在");
  return artifact;
}
