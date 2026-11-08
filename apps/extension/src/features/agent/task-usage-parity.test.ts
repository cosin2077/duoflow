import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import {
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  MessageIdSchema,
} from "@web-assist/contracts";
import { parse } from "acorn";
import { describe, expect, it } from "vitest";
import { upstreamRepository } from "../../../../../scripts/upstream-snapshot.mjs";
import {
  beginTaskRequest,
  currentTaskCycleId,
  settleTaskRequest,
  taskUsageFor,
} from "./task-usage";

const commit = "7ad6548e6678b47423d71118936c59d99dd37b89";
const source = execFileSync(
  "git",
  ["--no-replace-objects", "show", `${commit}:userscript/tampermonkey.web-assist.js`],
  {
    cwd: await upstreamRepository(),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  },
);
const names = new Set([
  "isPendingContinuationUserMessage",
  "currentUserTaskCycleId",
  "normalizeTaskUsage",
  "ensureTaskUsage",
]);
const functions: string[] = [];
function visit(node: unknown): void {
  if (!node || typeof node !== "object") return;
  const value = node as { type?: string; id?: { name?: string }; start?: number; end?: number };
  if (value.type === "FunctionDeclaration" && value.id?.name && names.has(value.id.name)) {
    functions.push(source.slice(value.start, value.end));
    return;
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) for (const entry of child) visit(entry);
    else if (child && typeof child === "object") visit(child);
  }
}
visit(parse(source, { ecmaVersion: "latest" }));
if (functions.length !== names.size) throw new Error("Fixed upstream task-usage functions missing");
const oracle = runInNewContext(`${functions.join("\n")}
({ id: currentUserTaskCycleId, ensure: ensureTaskUsage });`) as {
  id(messages: unknown[]): string;
  ensure(conversation: Record<string, unknown>): Record<string, unknown>;
};
const conversationId = createId("conversation");
function message(content: string, role: "user" | "assistant" = "user") {
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role,
    content,
    createdAt: 1,
    updatedAt: 1,
  });
}
function conversation() {
  return ConversationSchema.parse({
    id: conversationId,
    title: "fixture",
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
  });
}
function common(task: ReturnType<typeof taskUsageFor>) {
  if (!task) return task;
  const { pending, ...rest } = task;
  void pending;
  return rest;
}
describe("fixed 0.83.0 user task usage differential", () => {
  it("agrees on fresh and legacy task completeness without copying history totals", () => {
    const request = message("检查页面");
    for (const messages of [[request], [request, message("旧答复", "assistant")]]) {
      const native = taskUsageFor(conversation(), messages);
      const upstream = oracle.ensure({
        ...conversation(),
        messages,
        stats: { turns: 194, totalTokens: 15100000 },
      });
      expect(common(native)).toEqual(JSON.parse(JSON.stringify(upstream)));
      expect(native?.totalTokens).toBe(0);
    }
  });
  it("keeps explicit continue, steer and background outcomes in the original task", () => {
    const first = message("整理页面");
    const continued = { ...message("继续"), taskCycleId: MessageIdSchema.parse(first.id) };
    const steer = CanonicalMessageSchema.parse({
      ...message("补充要求"),
      taskCycleId: first.id,
      promptEnvelope: {
        kind: "control",
        source: "user-steer",
        trust: "user",
        payload: "补充要求",
      },
    });
    const outcome = CanonicalMessageSchema.parse({
      ...message("后台完成"),
      kind: "background-tab-outcome",
    });
    const native = [first, continued, steer, outcome];
    const upstream = [
      first,
      continued,
      { ...steer, steer: true },
      { ...outcome, crossOutcome: true },
    ];
    expect(currentTaskCycleId(native)).toBe(oracle.id(upstream));
    const next = message("全新目标");
    expect(currentTaskCycleId([...native, next])).toBe(oracle.id([...upstream, next]));
  });
  it("counts requests independently of usage availability and retains a known lower bound", () => {
    const original = taskUsageFor(conversation(), [message("整理页面")]);
    if (!original) throw new Error("missing task");
    const reported = settleTaskRequest(beginTaskRequest(original), { totalTokens: 120 }, 23);
    const missing = settleTaskRequest(beginTaskRequest(reported), undefined, 42);
    expect(missing).toMatchObject({
      turns: 2,
      totalTokens: 120,
      hasUsage: true,
      tokensComplete: false,
      lastLatencyMs: 42,
      pending: false,
    });
    expect(missing.taskCycleId).toBe(original.taskCycleId);
  });
});
