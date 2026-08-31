import type { ToolCall } from "@web-assist/contracts";

import { ClickAtTargetResolutionSchema, type PageCommand } from "../page-control/types";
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
