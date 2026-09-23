import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AuthUser } from "../auth/auth-tenant.js";
import { AppError } from "../shared/errors.js";
import type { StoragePolicy } from "../storage/storage-policy.js";
import { redactApprovalText } from "./approval-store.js";

// VPS 能力层 L1：硬编码底线 + 进程治理。Server Workspace 来自租户解析器，
// 不在本模块按 root/username 重新拼接路径；执行期间持有租户写 reservation 并监控存储边界。

export interface VpsExecSuccess {
  readonly ok: true;
  readonly exit: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly truncated: boolean;
  readonly cwd: string;
}

export interface VpsExecRejection {
  readonly ok: false;
  readonly error: string;
  readonly layer: "hard" | "judge";
  readonly code?: string;
  readonly decision?: "confirm" | "deny";
  readonly reason?: string;
}

export type VpsExecResult = VpsExecSuccess | VpsExecRejection;

export type VpsCwdResolution = { readonly ok: true; readonly cwd: string } | VpsExecRejection;

export interface VpsExecOptions {
  readonly command: string;
  readonly cwd?: string;
}

export interface VpsTenantStorageContext {
  readonly workspace: string;
  readonly storagePolicy: StoragePolicy;
}

interface VpsExecGatewayOptions {
  readonly tenantFor: (user: AuthUser) => VpsTenantStorageContext;
  readonly log?: { info: (obj: Record<string, unknown>, msg: string) => void };
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly storageCheckIntervalMs?: number;
  /** 测试可显式关闭；Linux 生产环境默认强制 bwrap。 */
  readonly sandboxCommand?: string | false;
}

// L1 灾难模式正则：命中即拒，judge 不会被执行（不可协商底线）
const CATASTROPHIC_PATTERNS: readonly RegExp[] = [
  // rm 带任意 flags 后直接作用于根（/、/*、/ bin 等以空白/*/结尾的目标）
  /\brm\s+[^;|&]*\s\/(?:\s|$|\*)/,
  /mkfs(?:\.\w+)?\b/,
  /dd\s+[^|;&]*\bif=/,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, // fork bomb
  /chmod\s+-R\s+777\s+\/(?:\s|$)/,
  />\s*\/dev\/sd[a-z]/,
];

// 受保护路径：命令行含这些名字即拒（凭据与数据真源，Agent 永不可触）
const PROTECTED_PATH_NAMES = [".env", "wa_auth_users.env", "web-assist-data"] as const;

const EXEC_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 200 * 1024;
const STORAGE_CHECK_INTERVAL_MS = 250;
const MINIMAL_ENV = {
  PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
  HOME: "",
  LANG: "C.UTF-8",
};

export interface VpsExecGateway {
  /** Server Workspace（绝对路径），由租户 storage paths 提供。 */
  workspaceFor(user: AuthUser): string;
  resolveCwd(user: AuthUser, requested?: string): VpsCwdResolution;
  execute(user: AuthUser, options: VpsExecOptions): Promise<VpsExecResult>;
}

export function rejectHard(error: string, code?: string): VpsExecRejection {
  return { ok: false, error, layer: "hard", ...(code ? { code } : {}) };
}

function isPathWithin(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

// L1 分类纯函数：只做判定、永不执行。测试必须用本函数断言分类语义，
// 绝不允许通过真实 execute 危险命令来验证（见 test/security/vps-exec-gateway.test.ts 头注）。
export function classifyHardRules(
  command: string,
  cwd: string,
  allowedWorkspace?: string,
): VpsExecRejection | null {
  const trimmed = command.trim();
  // 保守检查整条命令中的明确提权程序名，覆盖复合命令、env/command 包装及绝对路径。
  // 这是文本底线，不将任意 bash 代码视作可由正则完整验证的沙箱。
  if (/(?:^|[\s;|&()"'`/])(?:sudo|su)(?=$|[\s;|&()"'`])/.test(trimmed))
    return rejectHard("禁止提权命令（sudo/su）");
  for (const pattern of CATASTROPHIC_PATTERNS) {
    if (pattern.test(trimmed))
      return rejectHard(`命中灾难模式底线：${pattern.source.slice(0, 60)}`);
  }
  // 保护路径：对命令文本与 cwd 同时检查（`cat .env`、`cd /x && cat .env`、cwd 指向数据目录均拦）
  const normalizedWorkspace = allowedWorkspace ? path.resolve(allowedWorkspace) : undefined;
  const commandTouchesProtectedPath = PROTECTED_PATH_NAMES.some((name) => trimmed.includes(name));
  const cwdTouchesProtectedPath = PROTECTED_PATH_NAMES.some((name) => cwd.includes(name));
  const cwdIsAllowedWorkspace = normalizedWorkspace
    ? isPathWithin(normalizedWorkspace, path.resolve(cwd))
    : false;
  if (commandTouchesProtectedPath || (cwdTouchesProtectedPath && !cwdIsAllowedWorkspace)) {
    return rejectHard("命令涉及受保护路径（server 凭据/数据目录）");
  }
  return null;
}

function storageRejection(error: unknown): VpsExecRejection {
  if (error instanceof AppError && error.code === "STORAGE_QUOTA_EXCEEDED") {
    return rejectHard(
      "Server Workspace 写入超过当前租户存储配额，已终止命令",
      "VPS_QUOTA_EXCEEDED",
    );
  }
  if (error instanceof AppError && error.code === "DISK_SPACE_LOW") {
    return rejectHard("Server 可用磁盘空间低于安全下限，已终止命令", "VPS_DISK_SPACE_LOW");
  }
  return rejectHard("Server Workspace 存储边界检查失败，已终止命令", "VPS_STORAGE_CHECK_FAILED");
}

export function createVpsExecGateway(options: VpsExecGatewayOptions): VpsExecGateway {
  const {
    tenantFor,
    log = { info: () => {} },
    timeoutMs = EXEC_TIMEOUT_MS,
    maxOutputBytes = MAX_OUTPUT_BYTES,
    storageCheckIntervalMs = STORAGE_CHECK_INTERVAL_MS,
    sandboxCommand = process.platform === "linux" ? "bwrap" : false,
  } = options;

  // 懒创建：不在构造期 mkdir，避免部署 staging 用户抢先创建生产目录。
  const ensureWorkspace = (
    user: AuthUser,
    tenant = tenantFor(user),
  ): { workspace: string; storagePolicy: StoragePolicy } | { error: VpsExecRejection } => {
    const workspace = tenant.workspace;
    if (!tenant.storagePolicy.isPathWithinRoot(workspace)) {
      return {
        error: rejectHard("Server Workspace 不属于当前租户存储根", "VPS_WORKSPACE_OUTSIDE_STORAGE"),
      };
    }
    try {
      fs.mkdirSync(workspace, { recursive: true });
      return { workspace, storagePolicy: tenant.storagePolicy };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        error: rejectHard(`Server Workspace 初始化失败（${message}）`, "VPS_WORKSPACE_INIT_FAILED"),
      };
    }
  };

  const workspaceFor = (user: AuthUser): string => tenantFor(user).workspace;

  const resolveCwdInWorkspace = (workspace: string, requested?: string): VpsCwdResolution => {
    try {
      const workspaceStats = fs.lstatSync(workspace);
      if (!workspaceStats.isDirectory() || workspaceStats.isSymbolicLink())
        return rejectHard("Server Workspace 目录类型无效", "VPS_WORKSPACE_INVALID");
      const realWorkspace = fs.realpathSync(workspace);
      const cwd = path.resolve(workspace, requested?.trim() || ".");
      if (!isPathWithin(workspace, cwd))
        return rejectHard("cwd 必须位于 Server Workspace 内", "VPS_CWD_OUTSIDE");
      const cwdStats = fs.lstatSync(cwd);
      if (!cwdStats.isDirectory() || cwdStats.isSymbolicLink())
        return rejectHard("cwd 必须位于 Server Workspace 内", "VPS_CWD_OUTSIDE");
      const realCwd = fs.realpathSync(cwd);
      if (!isPathWithin(realWorkspace, realCwd))
        return rejectHard("cwd 必须位于 Server Workspace 内", "VPS_CWD_OUTSIDE");
      return { ok: true, cwd };
    } catch (error) {
      if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT")
        return rejectHard("cwd 不存在或不是目录", "VPS_CWD_MISSING");
      return rejectHard("cwd 必须位于 Server Workspace 内", "VPS_CWD_OUTSIDE");
    }
  };

  const resolveCwd = (user: AuthUser, requested?: string): VpsCwdResolution => {
    const tenant = tenantFor(user);
    const ensured = ensureWorkspace(user, tenant);
    return "error" in ensured ? ensured.error : resolveCwdInWorkspace(ensured.workspace, requested);
  };

  const sandboxArgs = (workspace: string, cwd: string, command: string): readonly string[] => {
    const relativeCwd = path.relative(workspace, cwd).split(path.sep).join("/");
    const workspaceCwd = relativeCwd ? `/workspace/${relativeCwd}` : "/workspace";
    return [
      "--die-with-parent",
      "--unshare-pid",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
      "--dir",
      "/workspace",
      "--bind",
      workspace,
      "/workspace",
      "--ro-bind",
      "/usr",
      "/usr",
      "--ro-bind-try",
      "/lib",
      "/lib",
      "--ro-bind-try",
      "/lib64",
      "/lib64",
      "--setenv",
      "HOME",
      "/workspace",
      "--setenv",
      "PATH",
      "/usr/bin",
      "--chdir",
      workspaceCwd,
      "--",
      "/usr/bin/bash",
      "-c",
      command,
    ];
  };

  const executeProcess = (
    workspace: string,
    cwd: string,
    command: string,
    policy: StoragePolicy,
  ): Promise<VpsExecResult> =>
    new Promise((resolve) => {
      const safeCommand = redactApprovalText(command, 5_000);
      const startedAt = Date.now();
      const child = spawn(
        sandboxCommand || "/bin/bash",
        sandboxCommand ? sandboxArgs(workspace, cwd, command) : ["-c", command],
        {
          cwd: sandboxCommand ? "/" : cwd,
          detached: true,
          env: { ...MINIMAL_ENV, HOME: workspace },
          stdio: ["ignore", "pipe", "pipe"],
        },
      ) as ChildProcess & {
        stdout: NonNullable<ChildProcess["stdout"]>;
        stderr: NonNullable<ChildProcess["stderr"]>;
      };
      const childEvents = child as unknown as {
        on(event: "error", listener: (error: Error) => void): void;
        on(event: "close", listener: (code: number | null) => void): void;
      };

      let stdout = "";
      let stderr = "";
      let truncated = false;
      let killed = false;
      let settled = false;
      let stopping = false;
      let childExited = false;
      let received = 0;
      let storageFailure: VpsExecRejection | undefined;
      let monitorTimer: NodeJS.Timeout | undefined;
      let killWaitTimer: NodeJS.Timeout | undefined;
      let monitorInFlight = false;
      const stdoutDecoder = new StringDecoder("utf8");
      const stderrDecoder = new StringDecoder("utf8");
      const pid = child.pid;
      const stdoutStream = child.stdout;
      const stderrStream = child.stderr;
      const killGroup = () => {
        if (killed) return;
        killed = true;
        if (pid === undefined) return;
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          /* 进程组已退出 */
        }
      };

      const finish = (exit: number) => {
        if (settled || (stopping && !childExited)) return;
        settled = true;
        clearTimeout(timer);
        if (monitorTimer) clearInterval(monitorTimer);
        if (killWaitTimer) clearTimeout(killWaitTimer);
        if (!truncated) {
          stdout += stdoutDecoder.end();
          stderr += stderrDecoder.end();
        }
        const durationMs = Date.now() - startedAt;
        if (storageFailure) {
          log.info(
            { command: safeCommand, exit, durationMs, cwd, code: storageFailure.code },
            "vps exec rejected",
          );
          resolve(storageFailure);
          return;
        }
        log.info({ command: safeCommand, exit, durationMs, truncated, cwd }, "vps exec");
        resolve({ ok: true, exit, stdout, stderr, durationMs, truncated, cwd });
      };

      const stop = (failure?: VpsExecRejection) => {
        if (settled || stopping) return;
        stopping = true;
        if (failure) storageFailure = failure;
        else truncated = true;
        killGroup();
        // 先杀整个进程组，再等待 child close；超时只作为防止 reservation 永久占用的兜底。
        stdoutStream?.destroy();
        stderrStream?.destroy();
        killWaitTimer = setTimeout(() => {
          childExited = true;
          finish(-1);
        }, 1_000);
      };

      const appendOutput = (chunk: Buffer, isStdout: boolean) => {
        if (settled) return;
        const remaining = Math.max(0, maxOutputBytes - received);
        const accepted = chunk.subarray(0, remaining);
        received += accepted.length;
        if (isStdout) stdout += stdoutDecoder.write(accepted);
        else stderr += stderrDecoder.write(accepted);
        if (accepted.length < chunk.length) stop();
      };

      const monitorStorage = async () => {
        if (settled || stopping || monitorInFlight) return;
        monitorInFlight = true;
        try {
          await policy.assertUsageWithinLimits();
        } catch (error) {
          stop(storageRejection(error));
        } finally {
          monitorInFlight = false;
        }
      };

      stdoutStream?.on("data", (chunk: Buffer) => appendOutput(chunk, true));
      stderrStream?.on("data", (chunk: Buffer) => appendOutput(chunk, false));

      const timer = setTimeout(() => stop(), timeoutMs);
      monitorTimer = setInterval(() => void monitorStorage(), Math.max(1, storageCheckIntervalMs));
      void monitorStorage();

      childEvents.on("error", (error) => {
        if (settled) return;
        childExited = true;
        settled = true;
        clearTimeout(timer);
        if (monitorTimer) clearInterval(monitorTimer);
        if (killWaitTimer) clearTimeout(killWaitTimer);
        log.info({ command: safeCommand, error: error.message }, "vps exec spawn error");
        resolve({
          ok: false,
          error: `spawn 失败：${error.message}`,
          layer: "hard",
          code: "VPS_SPAWN_FAILED",
        });
      });
      childEvents.on("close", (code) => {
        childExited = true;
        finish(killed ? -1 : (code ?? -1));
      });
    });

  const execute = async (user: AuthUser, execOptions: VpsExecOptions): Promise<VpsExecResult> => {
    const tenant = tenantFor(user);
    const ensured = ensureWorkspace(user, tenant);
    if ("error" in ensured) {
      log.info({ layer: "hard", error: ensured.error.error }, "vps exec rejected");
      return ensured.error;
    }
    const workspace = ensured.workspace;
    const resolvedCwd = resolveCwdInWorkspace(workspace, execOptions.cwd);
    if (!resolvedCwd.ok) return resolvedCwd;
    const cwd = resolvedCwd.cwd;
    const command = execOptions.command;
    const safeCommand = redactApprovalText(command, 5_000);
    const hardRejection = classifyHardRules(command, cwd, workspace);
    if (hardRejection) {
      log.info({ command: safeCommand, layer: "hard" }, "vps exec rejected");
      return hardRejection;
    }
    const policy = ensured.storagePolicy;
    try {
      return await policy.withWriteReservation(() =>
        executeProcess(workspace, cwd, command, policy),
      );
    } catch (error) {
      const rejection = storageRejection(error);
      log.info(
        { command: safeCommand, error: rejection.error, code: rejection.code },
        "vps exec rejected",
      );
      return rejection;
    }
  };

  return { workspaceFor, resolveCwd, execute };
}
