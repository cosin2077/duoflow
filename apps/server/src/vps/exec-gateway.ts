import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AuthUser } from "../auth/auth-tenant.js";
import { AppError } from "../shared/errors.js";
import type { StoragePolicy } from "../storage/storage-policy.js";
import { redactApprovalText } from "./approval-store.js";

// VPS 能力层 L1：硬编码底线 + 进程治理。Server Workspace 来自租户解析器，
// 不在本模块按 root/username 重新拼接路径；执行期间持有租户写 reservation 并监控存储边界。

/** 终止原因：超时被杀 vs 输出超上限被截。旧版两者共用 truncated，Agent 无法区分。 */
export type VpsExecStopReason = "timeout" | "output_limit";

export interface VpsExecSuccess {
  readonly ok: true;
  readonly exit: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly truncated: boolean;
  /** 仅当本次执行被主动终止时出现；truncated 保留用于兼容旧调用方。 */
  readonly reason?: VpsExecStopReason;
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
const PROTECTED_PATH_NAMES = [".env", "wa_auth_users.env", "duoflow-data"] as const;

const EXEC_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 200 * 1024;
const STORAGE_CHECK_INTERVAL_MS = 250;
const SANDBOX_PREFLIGHT_TIMEOUT_MS = 3_000;
// 启动程序先通过只读挂载的私有 Unix socket 获取回执，再执行用户命令。
// bwrap 原生 child-pid 状态早于挂载完成，不能作为初始化成功证据。
const SANDBOX_BOOTSTRAP = `
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const socket = net.createConnection('/run/duoflow-control/ready.sock');
let reply = '';
socket.on('connect', () => socket.end('ready\\n'));
socket.on('data', (chunk) => { reply += chunk.toString(); });
socket.on('error', () => process.exit(125));
socket.on('end', () => {
  if (reply !== 'accepted\\n') process.exit(125);
  const result = spawnSync('/usr/bin/bash', ['-c', process.argv[1]], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
});
`;
// 与 systemd ProtectKernelTunables 的 /proc 保护对应；必须在新 procfs 创建之后挂载。
const PROC_READ_ONLY_PATHS = [
  "/proc/acpi",
  "/proc/bus",
  "/proc/fs",
  "/proc/irq",
  "/proc/scsi",
  "/proc/sys",
  "/proc/sysrq-trigger",
];
const PROC_MASKED_PATHS = ["/proc/kallsyms", "/proc/kcore", "/proc/latency_stats", "/proc/mtrr"];
const MINIMAL_ENV = {
  PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
  HOME: "",
  LANG: "C.UTF-8",
};

export interface VpsExecGateway {
  /** 启动阶段的无害沙箱探针；每个 gateway 缓存一次结果（包括失败）。 */
  ready(user: AuthUser): Promise<void>;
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
//
// 定位说明（重要）：L1 是"降低误触的启发式"，不是安全边界。
// - 受保护路径用子串匹配：既会误杀（命令里出现 duoflow-data 字样的正常操作），
//   也可被引号拆分、通配符、变量替换（如 ${HOME}/.env、"w"eb-assist-data）绕过。
// - 真正的隔离来自 bwrap 沙箱挂载；非 Linux 平台默认 sandboxCommand=false，
//   此时只有本函数与 judge 两层文本判定，不要把它当作可对抗的沙箱。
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
  // 子串匹配：见上方"定位说明"，这里刻意保持简单启发式，不试图解析 shell 语法。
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
      const trimmed = requested?.trim() || ".";
      let normalizedRequest = trimmed;
      if (trimmed === "/workspace" || trimmed === "~") {
        normalizedRequest = ".";
      } else if (trimmed.startsWith("/workspace/")) {
        normalizedRequest = trimmed.slice("/workspace/".length) || ".";
      } else if (trimmed.startsWith("~/")) {
        normalizedRequest = trimmed.slice(2) || ".";
      }
      const cwd = path.resolve(workspace, normalizedRequest);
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

  const sandboxArgs = (
    workspace: string,
    cwd: string,
    command: string,
    controlDir: string,
  ): readonly string[] => {
    const relativeCwd = path.relative(workspace, cwd).split(path.sep).join("/");
    const workspaceCwd = relativeCwd ? `/workspace/${relativeCwd}` : "/workspace";
    return [
      "--die-with-parent",
      "--unshare-pid",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      ...PROC_READ_ONLY_PATHS.flatMap((target) => ["--ro-bind-try", target, target]),
      ...PROC_MASKED_PATHS.filter((target) => fs.existsSync(target)).flatMap((target) => [
        "--ro-bind",
        "/dev/null",
        target,
      ]),
      "--tmpfs",
      "/tmp",
      "--dir",
      "/workspace",
      "--bind",
      workspace,
      "/workspace",
      "--ro-bind",
      controlDir,
      "/run/duoflow-control",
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
      "/usr/bin/node",
      "-e",
      SANDBOX_BOOTSTRAP,
      command,
    ];
  };

  const executeProcess = async (
    workspace: string,
    cwd: string,
    command: string,
    policy: StoragePolicy,
    processTimeoutMs = timeoutMs,
  ): Promise<VpsExecResult> => {
    let sandboxStarted = !sandboxCommand;
    let controlDir = "";
    let controlServer: net.Server | undefined;
    const connections = new Set<net.Socket>();
    try {
      if (sandboxCommand) {
        controlDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-shell-control-"));
        fs.chmodSync(controlDir, 0o700);
        controlServer = net.createServer((socket) => {
          connections.add(socket);
          socket.on("close", () => connections.delete(socket));
          socket.on("error", () => {});
          let message = "";
          socket.on("data", (chunk: Buffer) => {
            message = (message + chunk.toString("utf8")).slice(0, 64);
            if (message === "ready\n" && !sandboxStarted) {
              sandboxStarted = true;
              socket.end("accepted\n");
            } else if (message.length >= 6) socket.destroy();
          });
        });
        await new Promise<void>((resolve, reject) => {
          controlServer?.once("error", reject);
          controlServer?.listen(path.join(controlDir, "ready.sock"), resolve);
        });
      }
      return await new Promise((resolve) => {
        const safeCommand = redactApprovalText(command, 5_000);
        const startedAt = Date.now();
        const child = spawn(
          sandboxCommand || "/bin/bash",
          sandboxCommand ? sandboxArgs(workspace, cwd, command, controlDir) : ["-c", command],
          {
            cwd: sandboxCommand ? "/" : cwd,
            detached: true,
            env: { ...MINIMAL_ENV, HOME: workspace },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );

        let stdout = "";
        let stderr = "";
        let truncated = false;
        let stopReason: VpsExecStopReason | undefined;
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
          if (!sandboxStarted) {
            const failure = rejectHard(
              `Shell 沙箱初始化失败（exit=${exit}）；请检查 Bubblewrap 与服务隔离配置`,
              "VPS_SANDBOX_INIT_FAILED",
            );
            log.info(
              {
                command: safeCommand,
                exit,
                durationMs,
                cwd,
                code: failure.code,
                stderr: redactApprovalText(stderr, 1_000),
              },
              "vps sandbox init failed",
            );
            resolve(failure);
            return;
          }
          log.info(
            { command: safeCommand, exit, durationMs, truncated, why: stopReason, cwd },
            "vps exec",
          );
          resolve({
            ok: true,
            exit,
            stdout,
            stderr,
            durationMs,
            truncated,
            ...(stopReason === undefined ? {} : { reason: stopReason }),
            cwd,
          });
        };

        const stop = (failure?: VpsExecRejection, why: VpsExecStopReason = "timeout") => {
          if (settled || stopping) return;
          stopping = true;
          if (failure) storageFailure = failure;
          else {
            truncated = true;
            stopReason = why;
          }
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
          if (accepted.length < chunk.length) stop(undefined, "output_limit");
        };

        // 存储监控是外部写入的兜底：必须全量扫描（增量计数对子进程写入不可信），
        // 因此这里按 storageCheckIntervalMs 抽样，而不是跟着数据块频率跑。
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

        const timer = setTimeout(() => stop(), processTimeoutMs);
        monitorTimer = setInterval(
          () => void monitorStorage(),
          Math.max(1, storageCheckIntervalMs),
        );
        void monitorStorage();

        child.on("error", (error) => {
          if (settled) return;
          childExited = true;
          settled = true;
          clearTimeout(timer);
          if (monitorTimer) clearInterval(monitorTimer);
          if (killWaitTimer) clearTimeout(killWaitTimer);
          log.info({ command: safeCommand, error: error.message }, "vps exec spawn error");
          resolve(
            sandboxCommand
              ? rejectHard(
                  "Shell 沙箱进程无法启动，请检查 Bubblewrap 安装及运行权限",
                  "VPS_SANDBOX_INIT_FAILED",
                )
              : rejectHard(`spawn 失败：${error.message}`, "VPS_SPAWN_FAILED"),
          );
        });
        child.on("close", (code) => {
          childExited = true;
          finish(killed ? -1 : (code ?? -1));
        });
      });
    } catch {
      return rejectHard(
        "Shell 沙箱控制通道无法初始化，请检查运行时临时目录权限",
        "VPS_SANDBOX_INIT_FAILED",
      );
    } finally {
      for (const socket of connections) socket.destroy();
      if (controlServer?.listening)
        await new Promise<void>((resolve) => controlServer?.close(() => resolve()));
      if (controlDir) fs.rmSync(controlDir, { recursive: true, force: true });
    }
  };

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

  let sandboxReadiness: Promise<void> | undefined;
  const ready = (user: AuthUser): Promise<void> => {
    sandboxReadiness ??= (async () => {
      const ensured = ensureWorkspace(user);
      if ("error" in ensured)
        throw new AppError(
          503,
          ensured.error.code || "VPS_WORKSPACE_INIT_FAILED",
          ensured.error.error,
        );
      const result = await ensured.storagePolicy.withWriteReservation(() =>
        executeProcess(
          ensured.workspace,
          ensured.workspace,
          "/usr/bin/true",
          ensured.storagePolicy,
          Math.min(timeoutMs, SANDBOX_PREFLIGHT_TIMEOUT_MS),
        ),
      );
      if (!result.ok)
        throw new AppError(503, result.code || "VPS_SANDBOX_INIT_FAILED", result.error);
      if (result.exit !== 0 || result.truncated)
        throw new AppError(503, "VPS_SANDBOX_INIT_FAILED", "Shell 沙箱预检命令未正常完成");
    })();
    return sandboxReadiness;
  };
  return { workspaceFor, resolveCwd, execute, ready };
}
