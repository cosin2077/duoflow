import type { ToolCall } from "@duoflow/contracts";

import {
  ClickAtTargetResolutionSchema,
  type PageCommand,
  type TargetRisk,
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
): Promise<false | true | { context: NonNullable<ToolCall["approvalContext"]> }> {
  if (context.mode !== "guarded" || !context.target) return false;
  if (
    call.name !== "click_element" &&
    call.name !== "press_key" &&
    call.name !== "page_batch_actions"
  ) {
    return false;
  }
  if (
    context.fullAccessEnabled === true &&
    (context.surface ?? "agent") === "agent" &&
    (context.source === "user" || context.source === "server-remote")
  ) {
    return false;
  }
  const args = (call.arguments ?? {}) as Record<string, unknown>;
  if (call.name === "page_batch_actions") {
    const rawSteps = Array.isArray(args.steps) ? args.steps : [];
    const batchRevision = typeof args.revision === "number" ? args.revision : undefined;
    for (const rawStep of rawSteps) {
      if (!rawStep || typeof rawStep !== "object") continue;
      const step = rawStep as Record<string, unknown>;
      const action = step.action;
      if (action !== "click" && action !== "pressKey") continue;
      const key = action === "pressKey" && typeof step.key === "string" ? step.key : undefined;
      if (action === "pressKey" && (key === undefined || !/^(enter|numpadenter)$/iu.test(key))) {
        continue;
      }
      const index = typeof step.idx === "number" ? step.idx : undefined;
      const revision = typeof step.revision === "number" ? step.revision : batchRevision;
      const modifiers = Array.isArray(step.modifiers)
        ? step.modifiers.filter((value): value is "shift" | "ctrl" | "alt" | "meta" =>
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
        if (result.risk === "page-commit") {
          return { context: pageCommitApprovalContext(result, key, context.target.documentId) };
        }
      } catch {
        return true;
      }
    }
    return false;
  }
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
    if (result.risk !== "page-commit") return false;
    return { context: pageCommitApprovalContext(result, key, context.target.documentId) };
  } catch {
    return true;
  }
}

export function pageCommitApprovalContext(
  result: TargetRisk,
  key: string | undefined,
  documentId: string | undefined,
): NonNullable<ToolCall["approvalContext"]> {
  const label = result.label ?? result.hit;
  let destination = "";
  if (result.formAction) {
    try {
      const url = new URL(result.formAction);
      destination = `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
    } catch {
      destination = result.formAction;
    }
  }
  const verb = key ? `在「${label}」中按 ${key}` : `点击「${label}」`;
  const action = destination
    ? `${verb}，${result.method === "GET" ? "提交查询到" : "提交表单到"} ${destination}`
    : `${verb}（可能提交或产生不可撤销操作）`;
  return {
    kind: "page_commit",
    ...(documentId === undefined ? {} : { documentId }),
    action: action.slice(0, 300),
    target: result.hit.slice(0, 160),
    ...(result.formAction ? { formAction: result.formAction.slice(0, 400) } : {}),
    ...(result.method ? { method: result.method } : {}),
    fields: result.fields ?? [],
  };
}
