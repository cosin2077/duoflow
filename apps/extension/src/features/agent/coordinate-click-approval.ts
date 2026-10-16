import type { ToolCall } from "@web-assist/contracts";

import {
  ClickAtTargetResolutionSchema,
  type PageCommand,
  TargetRiskSchema,
} from "../page-control/types";
import type { DispatchContext } from "../tools/dispatcher";
import { ClickAtArgumentsSchema, type PageCommandSender } from "./page-tools";

export async function evaluateCoordinateClickApproval(
  send: PageCommandSender,
  call: ToolCall,
  context: DispatchContext,
): Promise<false | { context: NonNullable<ToolCall["approvalContext"]> }> {
  if (call.name !== "click_at" || context.mode !== "guarded" || !context.target?.documentId) {
    return false;
  }
  const input = ClickAtArgumentsSchema.parse(call.arguments);
  const command: PageCommand = {
    type: "resolveClickAt",
    x: input.x,
    y: input.y,
    space: input.space,
    ...(input.origin_x === undefined ? {} : { originX: input.origin_x }),
    ...(input.origin_y === undefined ? {} : { originY: input.origin_y }),
  };
  const resolution = ClickAtTargetResolutionSchema.parse(await send(context.target, command));
  if (resolution.risk !== "page-commit") return false;
  return {
    context: {
      kind: "click_at_target",
      documentId: context.target.documentId,
      targetToken: resolution.targetToken,
      hit: resolution.hit,
    },
  };
}

/**
 * Guarded-mode policy for indexed clicks and key presses: anything that may submit a form or
 * commit an irreversible action pauses for approval. Classification failures fail CLOSED.
 */
export async function evaluateCommitActionApproval(
  send: PageCommandSender,
  call: ToolCall,
  context: DispatchContext,
): Promise<boolean> {
  if (context.mode !== "guarded" || !context.target) return false;
  if (call.name !== "click_element" && call.name !== "press_key") return false;
  if (
    context.fullAccessEnabled === true &&
    (context.surface ?? "agent") === "agent" &&
    context.source === "user"
  ) {
    return false;
  }
  const args = (call.arguments ?? {}) as Record<string, unknown>;
  const index = typeof args.idx === "number" ? args.idx : undefined;
  const revision = typeof args.revision === "number" ? args.revision : undefined;
  const key = call.name === "press_key" && typeof args.key === "string" ? args.key : undefined;
  if (call.name === "press_key" && (key === undefined || !/^(enter|numpadenter)$/iu.test(key))) {
    return false;
  }
  const modifiers = Array.isArray(args.modifiers)
    ? args.modifiers.filter((value): value is "shift" | "ctrl" | "alt" | "meta" =>
        ["shift", "ctrl", "alt", "meta"].includes(String(value)),
      )
    : [];
  try {
    const result = TargetRiskSchema.parse(
      await send(context.target, {
        type: "classifyTarget",
        ...(index === undefined ? {} : { index }),
        ...(revision === undefined ? {} : { revision }),
        ...(key === undefined ? {} : { key }),
        modifiers,
      }),
    );
    return result.risk === "page-commit";
  } catch {
    return true;
  }
}
