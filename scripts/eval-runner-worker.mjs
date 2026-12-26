#!/usr/bin/env node
/**
 * DuoFlow Host Eval Runner Worker
 *
 * Connects outbound to a DuoFlow Server instance, advertises available evaluation
 * suites on this host, claims jobs queued from the Admin Console, streams live
 * progress & logs back to the server, and auto-uploads the resulting eval report.
 *
 * Usage:
 *   DUOFLOW_SERVER_URL=https://duoflow-admin.example.com \
 *   DUOFLOW_TOKEN=<token> \
 *     pnpm eval:runner
 *
 *   # Custom runner id/name, subset of suites, or host-local extra suite config:
 *   node scripts/eval-runner-worker.mjs \
 *     --server https://duoflow-admin.example.com \
 *     --token <token> \
 *     --id gpu-box-1 \
 *     --name "Eval Host (Linux)" \
 *     --suites agent-core-micro,compaction-eval,browser-control-bench \
 *     --config ./eval-runner.local.json
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { loadLocalEvalEnv } from "./eval-env.mjs";
import { normalizeBaselineFile } from "./upload-eval-run.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const BUILTIN_SUITES = {
  "agent-core-micro": {
    supportsTaskIds: true,
    supportsModelOverride: false,
    supportsRepeat: false,
    buildInvocation(job, outputFile) {
      const args = [
        "--filter",
        "@duoflow/extension",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.eval.config.ts",
      ];
      if (job.options?.taskIds?.length) {
        args.push("-t", escapeRegexUnion(job.options.taskIds));
      }
      return {
        command: resolvePnpmBin(),
        args,
        cwd: REPO_ROOT,
        env: { DUOFLOW_EVAL_MICRO_OUTPUT: outputFile },
      };
    },
  },
  "compaction-eval": {
    supportsTaskIds: true,
    supportsModelOverride: false,
    supportsRepeat: false,
    buildInvocation(job, outputFile) {
      const args = [
        "--filter",
        "@duoflow/extension",
        "exec",
        "vitest",
        "run",
        "--config",
        "vitest.compaction.config.ts",
      ];
      if (job.options?.taskIds?.length) {
        args.push("-t", escapeRegexUnion(job.options.taskIds));
      }
      return {
        command: resolvePnpmBin(),
        args,
        cwd: REPO_ROOT,
        env: { DUOFLOW_COMPACTION_EVAL_OUTPUT: outputFile },
      };
    },
  },
  "browser-control-bench": {
    supportsTaskIds: true,
    supportsModelOverride: false,
    supportsRepeat: false,
    buildInvocation(job, outputFile) {
      const args = [
        "--filter",
        "@duoflow/extension",
        "exec",
        "playwright",
        "test",
        "--config",
        "playwright.browser-bench.config.ts",
      ];
      if (job.options?.taskIds?.length) {
        args.push("--grep", escapeRegexUnion(job.options.taskIds));
      }
      return {
        command: resolvePnpmBin(),
        args,
        cwd: REPO_ROOT,
        env: { DUOFLOW_BENCH_OUTPUT: outputFile },
      };
    },
  },
  "agent-eval-live-stream-live": {
    supportsTaskIds: true,
    supportsModelOverride: true,
    supportsRepeat: true,
    buildInvocation(job, outputFile) {
      const args = [
        path.join(REPO_ROOT, "scripts", "run-live-stream-eval.mjs"),
        "--out",
        outputFile,
      ];
      if (job.options?.mode) args.push("--mode", String(job.options.mode));
      else args.push("--live");
      if (job.options?.tier) args.push("--tier", String(job.options.tier));
      if (job.options?.repeat) args.push("--repeat", String(job.options.repeat));
      if (job.options?.model) args.push("--model", String(job.options.model));
      if (job.options?.taskIds?.length) args.push("--cases", job.options.taskIds.join(","));
      if (process.env.DUOFLOW_EVAL_RUNNER_MOCK_LIVE === "1") args.push("--mock-live");
      return {
        command: process.execPath,
        args,
        cwd: REPO_ROOT,
        env: {},
      };
    },
  },
};

function resolvePnpmBin() {
  return process.platform === "win32" ? "pnpm.cmd" : "pnpm";
}

function escapeRegexUnion(values) {
  return values.map((v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
}

function slug(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function stripAnsi(text) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI escape codes
  return String(text || "").replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

export function redactSecrets(text, extraSecrets = []) {
  let out = String(text || "");
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]");
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, "[REDACTED]");
  out = out.replace(
    /((?:api[_-]?key|token|password|secret)\s*[=:]\s*)([^\s"',;]+)/gi,
    "$1[REDACTED]",
  );
  return out;
}

export function resolveApiBase(serverUrl) {
  const trimmed = String(serverUrl || "")
    .trim()
    .replace(/\/+$/, "");
  if (!trimmed) throw new Error("Missing server URL (set DUOFLOW_SERVER_URL or --server)");
  if (trimmed.endsWith("/api/console")) return trimmed.slice(0, -"/console".length);
  if (trimmed.endsWith("/console")) return `${trimmed.slice(0, -"/console".length)}/api`;
  if (trimmed.endsWith("/api")) return trimmed;
  if (trimmed.endsWith("/duoflow")) return `${trimmed}/api`;
  return `${trimmed}/duoflow/api`;
}

export function parseLiveCaseLine(rawLine) {
  const line = stripAnsi(rawLine).trim();
  if (!line) return null;

  // 1. Structured marker emitted by custom/external runners:
  //    [EVAL_CASE] {"taskId":"101","status":"passed","durationSec":12.4,"turns":8}
  const markerIdx = line.indexOf("[EVAL_CASE]");
  if (markerIdx >= 0) {
    const jsonText = line.slice(markerIdx + "[EVAL_CASE]".length).trim();
    try {
      const parsed = JSON.parse(jsonText);
      if (parsed?.taskId && parsed.status) {
        const status = ["passed", "retry_passed", "failed", "blocked", "skipped"].includes(
          parsed.status,
        )
          ? parsed.status
          : parsed.passed
            ? "passed"
            : "failed";
        return {
          taskId: String(parsed.taskId).trim(),
          status,
          durationSec:
            parsed.durationSec !== undefined && parsed.durationSec !== null
              ? Number(parsed.durationSec)
              : null,
          turns: parsed.turns !== undefined && parsed.turns !== null ? Number(parsed.turns) : null,
          error: parsed.error ? String(parsed.error).slice(0, 500) : null,
        };
      }
    } catch {
      // Fall through to heuristic parsing
    }
  }

  // 2. Playwright list output: e.g. "✓  1 [chromium] › ... › sensitive-input-top (1.2s)"
  const pwMatch = line.match(/^([✓✔✘×✕⊘-])\s+\d+\s+.*?›\s+([^(\n]+?)(?:\s+\(([\d.]+)(ms|s|m)\))?$/);
  if (pwMatch) {
    const sym = pwMatch[1];
    const parts = pwMatch[2].split("›");
    const title = parts[parts.length - 1].trim();
    let durationSec = null;
    if (pwMatch[3] && pwMatch[4]) {
      const val = Number(pwMatch[3]);
      if (Number.isFinite(val)) {
        durationSec =
          pwMatch[4] === "ms"
            ? Math.round((val / 1000) * 100) / 100
            : pwMatch[4] === "m"
              ? val * 60
              : val;
      }
    }
    const status =
      sym === "✓" || sym === "✔" ? "passed" : sym === "⊘" || sym === "-" ? "skipped" : "failed";
    return { taskId: title.slice(0, 160), status, durationSec, turns: null, error: null };
  }

  // 3. Vitest verbose output: e.g. "✓ evals/agent-micro.bench.ts > prompt-cache 120ms"
  const vtMatch = line.match(/^([✓✔×✕])\s+.*?>\s+([^\n]+?)(?:\s+(\d+(?:\.\d+)?)(ms|s))?$/);
  if (vtMatch) {
    const sym = vtMatch[1];
    const title = vtMatch[2].trim();
    let durationSec = null;
    if (vtMatch[3] && vtMatch[4]) {
      const val = Number(vtMatch[3]);
      if (Number.isFinite(val)) {
        durationSec = vtMatch[4] === "ms" ? Math.round((val / 1000) * 100) / 100 : val;
      }
    }
    return {
      taskId: title.slice(0, 160),
      status: sym === "✓" || sym === "✔" ? "passed" : "failed",
      durationSec,
      turns: null,
      error: null,
    };
  }

  return null;
}

export function loadExternalSuiteConfig(configPath) {
  if (!configPath) return {};
  const abs = path.resolve(process.cwd(), configPath);
  const raw = JSON.parse(fs.readFileSync(abs, "utf8"));
  const suitesObj = raw?.suites && typeof raw.suites === "object" ? raw.suites : {};
  const result = {};
  for (const [suiteName, entry] of Object.entries(suitesObj)) {
    if (!entry || typeof entry !== "object") continue;
    const cmdArr = Array.isArray(entry.command)
      ? entry.command.map((s) => String(s))
      : typeof entry.command === "string"
        ? [entry.command]
        : [];
    if (cmdArr.length === 0) continue;
    const [command, ...baseArgs] = cmdArr;
    const extraArgs = Array.isArray(entry.args) ? entry.args.map((s) => String(s)) : [];
    const cwd = entry.cwd ? path.resolve(path.dirname(abs), String(entry.cwd)) : REPO_ROOT;
    result[suiteName] = {
      supportsTaskIds: Boolean(entry.taskIdsFlag || entry.supportsTaskIds),
      supportsModelOverride: Boolean(
        entry.modelFlag || entry.modelEnv || entry.supportsModelOverride,
      ),
      supportsRepeat: Boolean(entry.repeatFlag || entry.supportsRepeat),
      buildInvocation(job, defaultOutputFile) {
        const outputFile = entry.outputFile
          ? path.resolve(cwd, String(entry.outputFile).replace("{{jobId}}", job.jobId))
          : defaultOutputFile;
        const vars = {
          "{{outputFile}}": outputFile,
          "{{jobId}}": job.jobId,
          "{{suite}}": job.suite,
          "{{model}}": job.options?.model || "",
          "{{taskIdsCsv}}": (job.options?.taskIds || []).join(entry.taskIdsSeparator || ","),
        };
        const substitute = (token) => {
          let out = token;
          for (const [k, v] of Object.entries(vars)) out = out.split(k).join(v);
          return out;
        };
        const args = [...baseArgs, ...extraArgs].map(substitute);
        if (entry.taskIdsFlag && job.options?.taskIds?.length) {
          args.push(
            String(entry.taskIdsFlag),
            job.options.taskIds.join(entry.taskIdsSeparator || ","),
          );
        }
        if (entry.modelFlag && job.options?.model) {
          args.push(String(entry.modelFlag), String(job.options.model));
        }
        if (entry.repeatFlag && job.options?.repeat) {
          args.push(String(entry.repeatFlag), String(job.options.repeat));
        }
        const env = {
          ...(entry.extraEnv && typeof entry.extraEnv === "object" ? entry.extraEnv : {}),
        };
        if (entry.outputEnv) env[String(entry.outputEnv)] = outputFile;
        if (entry.modelEnv && job.options?.model)
          env[String(entry.modelEnv)] = String(job.options.model);
        return { command, args, cwd, env, outputFile };
      },
    };
  }
  return result;
}

export function parseWorkerArgs(argv = [], env = process.env) {
  const defaultHost = slug(os.hostname()) || "eval-host";
  const opts = {
    server: env.DUOFLOW_SERVER_URL || "",
    token: env.DUOFLOW_TOKEN || "",
    runnerId: env.DUOFLOW_EVAL_RUNNER_ID || `runner-${defaultHost}`,
    runnerName: env.DUOFLOW_EVAL_RUNNER_NAME || `${os.hostname()} (${process.platform})`,
    suites: env.DUOFLOW_EVAL_RUNNER_SUITES
      ? env.DUOFLOW_EVAL_RUNNER_SUITES.split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : null,
    configPath: env.DUOFLOW_EVAL_RUNNER_CONFIG || "",
    pollMs: Number(env.DUOFLOW_EVAL_RUNNER_POLL_MS || 15_000),
    once: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--server" && argv[i + 1]) opts.server = argv[++i];
    else if (arg === "--token" && argv[i + 1]) opts.token = argv[++i];
    else if (arg === "--id" && argv[i + 1]) opts.runnerId = argv[++i];
    else if (arg === "--name" && argv[i + 1]) opts.runnerName = argv[++i];
    else if (arg === "--suites" && argv[i + 1]) {
      opts.suites = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--config" && argv[i + 1]) opts.configPath = argv[++i];
    else if (arg === "--poll-ms" && argv[i + 1]) opts.pollMs = Number(argv[++i]);
    else if (arg === "--once") opts.once = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "-h" || arg === "--help") opts.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function readExtensionVersion() {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "apps", "extension", "package.json"), "utf8"),
    );
    return pkg.version ? String(pkg.version) : null;
  } catch {
    return null;
  }
}

function readGitSha() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

async function apiPost(apiBase, token, routePath, body, signal) {
  const res = await fetch(`${apiBase}${routePath}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text().catch(() => "");
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${routePath}: ${data?.error || text.slice(0, 240)}`);
  }
  return data;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function executeJob(job, suiteDef, { apiBase, token, secrets }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-eval-job-"));
  const defaultOutFile = path.join(tmpDir, `${job.jobId}.json`);
  const invocation = suiteDef.buildInvocation(job, defaultOutFile);
  const outputFile = invocation.outputFile || defaultOutFile;
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });

  const claimToken = job.claimToken;
  const logQueue = [];
  const caseQueue = [];
  let currentPhase = "running";
  let currentTaskId = null;
  let cancelRequested = false;
  let flushInFlight = false;
  let flushNeeded = false;
  let child = null;
  let killTimer = null;

  const enqueueLog = (level, rawText, extra = {}) => {
    const cleaned = redactSecrets(stripAnsi(rawText), secrets).trimEnd();
    if (!cleaned) return;
    logQueue.push({
      ts: Date.now(),
      level,
      text: cleaned.slice(0, 1000),
      ...extra,
    });
  };

  const triggerCancel = () => {
    if (!child || child.killed) return;
    enqueueLog("warn", "Stopping child process due to cancellation request...");
    try {
      child.kill("SIGTERM");
    } catch {}
    killTimer = setTimeout(() => {
      try {
        child?.kill("SIGKILL");
      } catch {}
    }, 4000);
    killTimer.unref();
  };

  const flushProgress = async (forceHeartbeat = false) => {
    if (flushInFlight) {
      flushNeeded = true;
      return;
    }
    if (!forceHeartbeat && logQueue.length === 0 && caseQueue.length === 0) return;
    flushInFlight = true;
    try {
      const logs = logQueue.splice(0, 80);
      const cases = caseQueue.splice(0, 80);
      const res = await apiPost(
        apiBase,
        token,
        `/evals/jobs/${encodeURIComponent(job.jobId)}/progress`,
        {
          claimToken,
          phase: currentPhase,
          currentTaskId,
          ...(logs.length > 0 ? { logs } : {}),
          ...(cases.length > 0 ? { cases } : {}),
        },
      );
      if (res?.cancelRequested && !cancelRequested) {
        cancelRequested = true;
        triggerCancel();
      }
    } catch (err) {
      console.warn(`[eval-runner] progress push failed for ${job.jobId}: ${err.message}`);
    } finally {
      flushInFlight = false;
      if (flushNeeded || logQueue.length > 0 || caseQueue.length > 0) {
        flushNeeded = false;
        void flushProgress(false);
      }
    }
  };

  enqueueLog("info", `Launching ${job.suite}: ${invocation.command} ${invocation.args.join(" ")}`);
  await flushProgress(true);

  const flushTimer = setInterval(() => void flushProgress(false), 700);
  const heartbeatTimer = setInterval(() => void flushProgress(true), 2500);
  flushTimer.unref();
  heartbeatTimer.unref();

  let exitCode = null;
  let exitSignal = null;
  let spawnError = null;
  let lastErrorLine = "";

  const handleChunkLines = (level) => {
    let buffer = "";
    return (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const parsedCase = parseLiveCaseLine(line);
        if (parsedCase) {
          currentTaskId = parsedCase.taskId;
          caseQueue.push(parsedCase);
          enqueueLog("case", line, {
            taskId: parsedCase.taskId,
            status: parsedCase.status,
          });
        } else {
          if (level === "error" && line.trim())
            lastErrorLine = redactSecrets(stripAnsi(line), secrets).trim();
          enqueueLog(level, line);
        }
      }
      if (logQueue.length >= 25 || caseQueue.length > 0) {
        void flushProgress(false);
      }
    };
  };

  try {
    await new Promise((resolve) => {
      child = spawn(invocation.command, invocation.args, {
        cwd: invocation.cwd,
        env: { ...process.env, ...invocation.env },
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.on("data", handleChunkLines("info"));
      child.stderr.on("data", handleChunkLines("warn"));
      child.once("error", (err) => {
        spawnError = err;
        resolve();
      });
      child.once("close", (code, sig) => {
        exitCode = code;
        exitSignal = sig;
        resolve();
      });
    });
  } finally {
    clearInterval(flushTimer);
    clearInterval(heartbeatTimer);
    if (killTimer) clearTimeout(killTimer);
  }

  await flushProgress(true);

  try {
    if (cancelRequested) {
      await apiPost(apiBase, token, `/evals/jobs/${encodeURIComponent(job.jobId)}/complete`, {
        claimToken,
        status: "cancelled",
      });
      return;
    }

    if (spawnError) {
      await apiPost(apiBase, token, `/evals/jobs/${encodeURIComponent(job.jobId)}/complete`, {
        claimToken,
        status: "failed",
        error: `Failed to spawn runner command: ${spawnError.message}`,
      });
      return;
    }

    // Check if structured eval output JSON was written (even if exit code is non-zero due to failing cases)
    if (fs.existsSync(outputFile)) {
      currentPhase = "uploading";
      enqueueLog(
        "info",
        `Normalizing and uploading eval report from ${path.basename(outputFile)}...`,
      );
      await flushProgress(true);

      const extVersion = readExtensionVersion();
      const gitSha = readGitSha();
      const { mainRun } = normalizeBaselineFile(outputFile, {
        verdict: job.options?.verdict || "experiment",
        label: job.options?.label || undefined,
      });
      const runId = slug(`${job.suite}-${extVersion ? `v${extVersion}-` : ""}${job.jobId}`).slice(
        0,
        120,
      );
      const uploadPayload = {
        ...mainRun,
        runId,
        suite: job.suite,
        extensionVersion: mainRun.extensionVersion || extVersion,
        gitSha: mainRun.gitSha || gitSha,
        model: job.options?.model || mainRun.model || null,
        verdict: job.options?.verdict || "experiment",
        source: "console-runner",
        createdAt: new Date().toISOString(),
        notes: job.options?.notes || mainRun.notes || `Triggered via Console job ${job.jobId}`,
      };
      if (job.options?.label) {
        uploadPayload.label = job.options.label;
      } else if (job.options?.taskIds?.length) {
        uploadPayload.label = `${extVersion ? `v${extVersion} ` : ""}(rerun ${job.options.taskIds.length} task${job.options.taskIds.length > 1 ? "s" : ""})`;
      }

      const uploaded = await apiPost(apiBase, token, "/evals/runs", uploadPayload);
      const uploadedSummary = uploaded?.run?.summary || uploadPayload.summary;
      const cases = Array.isArray(uploadPayload.cases) ? uploadPayload.cases : [];
      const summary =
        uploadedSummary ||
        (cases.length > 0
          ? {
              total: cases.length,
              passed: cases.filter(
                (c) => c.passed || c.status === "passed" || c.status === "retry_passed",
              ).length,
              blocked: cases.filter((c) => c.blocked || c.status === "blocked").length,
              failed: cases.filter(
                (c) =>
                  !(c.passed || c.status === "passed" || c.status === "retry_passed") &&
                  !(c.blocked || c.status === "blocked"),
              ).length,
            }
          : null);
      await apiPost(apiBase, token, `/evals/jobs/${encodeURIComponent(job.jobId)}/complete`, {
        claimToken,
        status: "completed",
        resultRunId: uploaded?.run?.runId || runId,
        ...(summary
          ? {
              progress: {
                total: summary.total,
                completed: summary.total,
                passed: summary.passed,
                failed: summary.failed,
                blocked: summary.blocked,
              },
            }
          : {}),
      });
      return;
    }

    // No structured output JSON produced
    if (exitCode === 0) {
      await apiPost(apiBase, token, `/evals/jobs/${encodeURIComponent(job.jobId)}/complete`, {
        claimToken,
        status: "completed",
      });
    } else {
      const reason =
        lastErrorLine ||
        `Command exited with code ${exitCode ?? "?"}${exitSignal ? ` (signal ${exitSignal})` : ""} and produced no report JSON.`;
      await apiPost(apiBase, token, `/evals/jobs/${encodeURIComponent(job.jobId)}/complete`, {
        claimToken,
        status: "failed",
        error: reason.slice(0, 1500),
      });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  loadLocalEvalEnv(REPO_ROOT);
  const opts = parseWorkerArgs(process.argv.slice(2), process.env);
  if (opts.help) {
    console.log(`DuoFlow Host Eval Runner Worker

Usage:
  DUOFLOW_SERVER_URL=https://duoflow-admin.example.com DUOFLOW_TOKEN=<token> pnpm eval:runner [options]

Options:
  --server <url>       Server origin or API base (env: DUOFLOW_SERVER_URL)
  --token <token>      Bearer token (env: DUOFLOW_TOKEN; never printed)
  --id <runnerId>      Stable runner ID (env: DUOFLOW_EVAL_RUNNER_ID)
  --name <name>        Display name shown in Console (env: DUOFLOW_EVAL_RUNNER_NAME)
  --suites <csv>       Restrict advertised suites (env: DUOFLOW_EVAL_RUNNER_SUITES)
  --config <path>      Optional JSON config defining extra host suites (env: DUOFLOW_EVAL_RUNNER_CONFIG)
  --poll-ms <ms>       Long-poll duration in ms (default: 15000)
  --once               Claim and run a single job, then exit
  --dry-run            Print resolved runner capabilities and exit`);
    return;
  }

  const externalSuites = loadExternalSuiteConfig(opts.configPath);
  const allSuites = { ...BUILTIN_SUITES, ...externalSuites };
  const activeSuiteNames = opts.suites
    ? opts.suites.filter((s) => Boolean(allSuites[s]))
    : Object.keys(allSuites);

  if (activeSuiteNames.length === 0) {
    throw new Error(
      `No matching suites enabled. Available suites: ${Object.keys(allSuites).join(", ")}`,
    );
  }

  const capabilities = {
    supportsTaskIds: activeSuiteNames.filter((s) => allSuites[s].supportsTaskIds),
    supportsModelOverride: activeSuiteNames.filter((s) => allSuites[s].supportsModelOverride),
    supportsRepeat: activeSuiteNames.filter((s) => allSuites[s].supportsRepeat),
    platform: `${process.platform}/${process.arch}`,
    host: os.hostname(),
    version: readExtensionVersion(),
  };

  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          runnerId: opts.runnerId,
          runnerName: opts.runnerName,
          suites: activeSuiteNames,
          capabilities,
        },
        null,
        2,
      ),
    );
    return;
  }

  const apiBase = resolveApiBase(opts.server);
  if (!opts.token) {
    throw new Error("Missing Bearer token (set DUOFLOW_TOKEN or --token)");
  }

  const secrets = [
    opts.token,
    process.env.DUOFLOW_EVAL_API_KEY,
    process.env.DUOFLOW_EVAL_GEMINI_API_KEY,
    process.env.GEMINI_API_KEY,
    process.env.ANYSEARCH_API_KEY,
  ].filter(Boolean);

  let stopping = false;
  const pollAbort = new AbortController();
  const onStop = () => {
    stopping = true;
    pollAbort.abort();
  };
  process.once("SIGINT", onStop);
  process.once("SIGTERM", onStop);

  console.log(
    `[eval-runner] Connected runner "${opts.runnerName}" (${opts.runnerId}) → ${apiBase}`,
  );
  console.log(`[eval-runner] Advertised suites: ${activeSuiteNames.join(", ")}`);

  let backoffMs = 1500;
  while (!stopping) {
    try {
      const pullRes = await apiPost(
        apiBase,
        opts.token,
        "/evals/runners/pull",
        {
          runnerId: opts.runnerId,
          runnerName: opts.runnerName,
          suites: activeSuiteNames,
          capabilities,
          waitMs: opts.pollMs,
        },
        pollAbort.signal,
      );
      backoffMs = 1500;
      const job = pullRes?.job;
      if (job) {
        const suiteDef = allSuites[job.suite];
        if (!suiteDef) {
          await apiPost(
            apiBase,
            opts.token,
            `/evals/jobs/${encodeURIComponent(job.jobId)}/complete`,
            {
              claimToken: job.claimToken,
              status: "failed",
              error: `Runner does not support suite "${job.suite}"`,
            },
          );
        } else {
          console.log(
            `[eval-runner] Claimed job ${job.jobId} (suite=${job.suite}${job.options?.taskIds?.length ? `, tasks=${job.options.taskIds.length}` : ""})`,
          );
          await executeJob(job, suiteDef, { apiBase, token: opts.token, secrets });
          console.log(`[eval-runner] Finished job ${job.jobId}`);
        }
        if (opts.once) break;
      }
    } catch (err) {
      if (stopping || err?.name === "AbortError") break;
      console.error(`[eval-runner] Poll error: ${err.message} (retrying in ${backoffMs}ms)`);
      await sleep(backoffMs);
      backoffMs = Math.min(15_000, Math.round(backoffMs * 1.6));
    }
  }
  console.log("[eval-runner] Worker stopped.");
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
