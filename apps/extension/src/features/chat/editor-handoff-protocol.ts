import { ConversationIdSchema, RunIdSchema } from "@web-assist/contracts";
import { z } from "zod";

export const EDITOR_HANDOFF_PORT = "web-assist.conversation-editors";
export const OPEN_HANDOFF_PANEL = "web-assist.editor.open-sidepanel";
const id = z.string().min(1).max(100);
const index = z.number().int().nonnegative();
export const EditorOwnerSchema = z
  .object({
    surface: z.enum(["page", "sidepanel"]),
    windowId: index,
    tabId: index,
    conversationId: ConversationIdSchema,
    transferId: id,
  })
  .strict();
export const HandoffConversationSchema = z
  .object({
    runId: RunIdSchema,
    conversationId: ConversationIdSchema,
    tabId: index,
    windowId: index,
  })
  .strict();
export const EditorClientMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("hello"),
      surface: z.enum(["page", "sidepanel"]),
      windowId: index.optional(),
    })
    .strict(),
  z
    .object({ type: z.literal("select"), requestId: id, runId: RunIdSchema, editing: z.boolean() })
    .strict(),
  z.object({ type: z.literal("clear") }).strict(),
  // R7/P3: this surface stopped showing the conversation, so its editor lock must go.
  z.object({ type: z.literal("release"), conversationId: ConversationIdSchema }).strict(),
  z
    .object({
      type: z.literal("transfer"),
      requestId: id,
      runId: RunIdSchema,
      target: z.enum(["page", "sidepanel"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("prepared"),
      transferId: id,
      phase: z.enum(["outgoing", "incoming"]),
      ok: z.boolean(),
      revision: index.optional(),
      error: z.string().max(2048).optional(),
    })
    .strict(),
]);
export const EditorServerMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("welcome"), windowId: index, tabId: index.optional() }).strict(),
  z
    .object({
      type: z.literal("result"),
      requestId: id,
      ok: z.boolean(),
      owner: EditorOwnerSchema.optional(),
      error: z.string().max(2048).optional(),
    })
    .strict(),
  z.object({ type: z.literal("owner"), owner: EditorOwnerSchema }).strict(),
  // R7/P3: which surfaces are currently connected and showing this conversation. The owner
  // uses it for the "sync viewer" chip; a released conversation means the owner surface went
  // away and the remaining surface may type again.
  z
    .object({
      type: z.literal("presence"),
      conversationId: ConversationIdSchema,
      surfaces: z.array(z.enum(["page", "sidepanel"])).max(2),
    })
    .strict(),
  z.object({ type: z.literal("released"), conversationId: ConversationIdSchema }).strict(),
  z
    .object({
      type: z.literal("prepare"),
      transferId: id,
      phase: z.enum(["outgoing", "incoming"]),
      conversation: HandoffConversationSchema,
      expectedRevision: index.optional(),
    })
    .strict(),
  z.object({ type: z.literal("cancel"), transferId: id }).strict(),
]);
