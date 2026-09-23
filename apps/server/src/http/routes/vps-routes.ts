import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { AppError } from "../../shared/errors.js";
import { redactApprovalText } from "../../vps/approval-store.js";
import { classifyHardRules } from "../../vps/exec-gateway.js";
import {
  VpsApprovalActionResponseSchema,
  VpsApprovalApproveBodySchema,
  VpsApprovalDenyResponseSchema,
  VpsApprovalErrorSchema,
  VpsApprovalParamsSchema,
  VpsExecBodySchema,
  VpsExecResultSchema,
} from "../contracts.js";
import type { RouteContext } from "../route-context.js";

// VPS shell 执行端点。流程：路由级限流 → L1 硬拒（gateway 内）→ judge review → allow 执行。
// judge deny/confirm 与 L1 拒绝均以 200 + {ok:false} 结构返回（Agent 可读并据此调整），
// 限流/协议错误走 AppError（4xx，由全局错误处理器返回标准信封）。

const RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_MS = 60_000;

const rateBuckets = new Map<string, { startedAt: number; count: number }>();
let lastPruneAt = 0;

function checkRateLimit(key: string, now: number): void {
  if (now - lastPruneAt >= RATE_LIMIT_WINDOW_MS) {
    for (const [bucketKey, bucket] of rateBuckets) {
      if (now - bucket.startedAt >= RATE_LIMIT_WINDOW_MS) rateBuckets.delete(bucketKey);
    }
    lastPruneAt = now;
  }
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.startedAt >= RATE_LIMIT_WINDOW_MS) {
    rateBuckets.set(key, { startedAt: now, count: 1 });
    return;
  }
  bucket.count += 1;
  if (bucket.count > RATE_LIMIT_MAX)
    throw new AppError(429, "RATE_LIMITED", "VPS 命令请求过于频繁，请稍后重试");
}

function confirmMessage(reason: string, commandPreview: string): string {
  const preview = commandPreview.length > 200 ? `${commandPreview.slice(0, 200)}…` : commandPreview;
  return `安全审查要求人工确认后执行。\n审查意见：${reason}\n命令：${preview}`;
}

export async function registerVpsRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  // 未启用 VPS 能力：不注册路由（404），工具清单与 capabilities 同步隐藏
  if (!context.config.vpsEnabled) return;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { apiMount } = context;
  api.post(
    `${apiMount}/vps/exec`,
    {
      schema: {
        body: VpsExecBodySchema,
        response: { 200: VpsExecResultSchema },
      },
    },
    async (request) => {
      const user = context.getTenant(request).user;
      checkRateLimit(`user:${user.username}|ip:${request.ip}`, Date.now());
      const { command } = request.body;
      const cwdResult = context.vpsGateway.resolveCwd(user, request.body.cwd);
      if (!cwdResult.ok) return VpsExecResultSchema.parse(cwdResult);
      const cwd = cwdResult.cwd;
      // L1 先于 judge：危险命令不进 LLM（fail-fast + 省 API 调用）；execute 内会再次分类（双保险）
      const hard = classifyHardRules(command, cwd, context.vpsGateway.workspaceFor(user));
      if (hard) return VpsExecResultSchema.parse(hard);
      const verdict = await context.vpsJudge.review(command, cwd);
      if (verdict.decision === "deny") {
        const reason = redactApprovalText(verdict.reason, 200);
        return VpsExecResultSchema.parse({
          ok: false,
          error: `安全审查拒绝执行：${reason}`,
          layer: "judge",
          decision: "deny",
          reason,
        });
      }
      if (verdict.decision === "confirm") {
        const approval = context.vpsApprovals.create(user, {
          command,
          cwd,
          risk: verdict.risk,
          reason: verdict.reason,
        });
        return VpsExecResultSchema.parse({
          ok: false,
          error: "需要人工确认",
          layer: "judge",
          decision: "confirm",
          reason: approval.reason,
          need_confirmation: true,
          message: confirmMessage(approval.reason, approval.commandPreview),
          approval,
        });
      }
      return context.vpsGateway.execute(user, { command, cwd });
    },
  );
  api.post(
    `${apiMount}/vps/approvals/:approvalId/approve`,
    {
      schema: {
        params: VpsApprovalParamsSchema,
        body: VpsApprovalApproveBodySchema,
        response: { 200: VpsApprovalActionResponseSchema },
      },
    },
    async (request) => {
      const user = context.getTenant(request).user;
      checkRateLimit(`user:${user.username}|ip:${request.ip}`, Date.now());
      const decision = context.vpsApprovals.approveForUser(
        user,
        request.params.approvalId,
        request.body.commandHash,
      );
      if (!decision.ok) return VpsApprovalErrorSchema.parse(decision);
      const running = context.vpsApprovals.markRunningForUser(user, request.params.approvalId);
      if (!running.ok) return VpsApprovalErrorSchema.parse(running);
      try {
        const hard = classifyHardRules(
          decision.execution.command,
          decision.execution.cwd,
          context.vpsGateway.workspaceFor(user),
        );
        if (hard) {
          context.vpsApprovals.markFinishedForUser(user, request.params.approvalId, "failed");
          return VpsExecResultSchema.parse(hard);
        }
        const result = await context.vpsGateway.execute(
          user,
          decision.execution.cwd
            ? { command: decision.execution.command, cwd: decision.execution.cwd }
            : { command: decision.execution.command },
        );
        context.vpsApprovals.markFinishedForUser(
          user,
          request.params.approvalId,
          result.ok ? "completed" : "failed",
        );
        return result;
      } catch (error) {
        context.vpsApprovals.markFinishedForUser(user, request.params.approvalId, "failed");
        throw error;
      }
    },
  );
  api.post(
    `${apiMount}/vps/approvals/:approvalId/deny`,
    {
      schema: {
        params: VpsApprovalParamsSchema,
        response: { 200: VpsApprovalDenyResponseSchema.or(VpsApprovalErrorSchema) },
      },
    },
    async (request) => {
      const user = context.getTenant(request).user;
      checkRateLimit(`user:${user.username}|ip:${request.ip}`, Date.now());
      const decision = context.vpsApprovals.denyForUser(user, request.params.approvalId);
      if (!decision.ok) return VpsApprovalErrorSchema.parse(decision);
      return decision;
    },
  );
}
