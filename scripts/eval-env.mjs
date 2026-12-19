import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

function resolveRepoRoot() {
  if (typeof import.meta.url === "string" && import.meta.url.startsWith("file://")) {
    try {
      return resolve(fileURLToPath(import.meta.url), "..", "..");
    } catch {
      // Fall through to cwd walk
    }
  }
  let dir = process.cwd();
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(resolve(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = resolve(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

const REPO_ROOT = resolveRepoRoot();

const EVAL_ENV_KEYS = [
  "DUOFLOW_EVAL_BASE_URL",
  "DUOFLOW_EVAL_MODEL",
  "DUOFLOW_EVAL_JUDGE_MODEL",
  "DUOFLOW_EVAL_API_KEY",
  "DUOFLOW_EVAL_LIVE_STREAM",
  "DUOFLOW_EVAL_LIVE_MODE",
  "DUOFLOW_EVAL_LIVE_MODEL",
  "DUOFLOW_EVAL_LIVE_CASES",
  "DUOFLOW_EVAL_LIVE_TIER",
  "DUOFLOW_EVAL_GEMINI_API_KEY",
  "DUOFLOW_EVAL_GEMINI_BASE_URL",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "ANYSEARCH_API_KEY",
];

/**
 * Loads eval-related keys from the repository root `.env` (and falls back to
 * `~/.env` for keys still unset) without overwriting existing shell env vars.
 * @param {string} [rootDir]
 */
export function loadLocalEvalEnv(rootDir = REPO_ROOT) {
  const candidates = [resolve(rootDir, ".env")];
  const homeEnv = resolve(homedir(), ".env");
  if (homeEnv !== candidates[0]) candidates.push(homeEnv);
  const loaded = {};
  for (const envPath of candidates) {
    if (!existsSync(envPath)) continue;
    const parsed = parseEnv(readFileSync(envPath, "utf8"));
    for (const key of EVAL_ENV_KEYS) {
      const val = parsed[key];
      if (
        (!process.env[key] || process.env[key].trim() === "") &&
        val !== undefined &&
        val.trim() !== ""
      ) {
        process.env[key] = val;
        loaded[key] = true;
      }
    }
  }
  return loaded;
}

/**
 * Reads build attribution directly from the built extension bundle's `build-info.json`
 * so eval reports always reflect the exact bundle under test rather than checkout HEAD.
 * @param {{ extensionOutputPath?: string; fallbackVersion?: string }} [options]
 */
export function readExtensionBuildMeta(options = {}) {
  const outputDir = resolve(
    options.extensionOutputPath ??
      process.env.DUOFLOW_E2E_EXTENSION_PATH ??
      resolve(REPO_ROOT, "apps/extension/.output/chrome-mv3"),
  );
  const buildInfoPath = resolve(outputDir, "build-info.json");
  if (existsSync(buildInfoPath)) {
    try {
      const info = JSON.parse(readFileSync(buildInfoPath, "utf8"));
      return {
        buildInfoPresent: true,
        extensionVersion: info.version ?? options.fallbackVersion ?? "unknown",
        buildId: info.buildId ?? null,
        bundleHash: info.bundleHash ?? null,
        gitSha:
          typeof info.sourceCommit === "string" && info.sourceCommit.length >= 8
            ? info.sourceCommit.slice(0, 8)
            : "unknown",
        sourceCommit: info.sourceCommit ?? null,
        sourceDirty: typeof info.sourceDirty === "boolean" ? info.sourceDirty : null,
        builtAt: info.builtAt ?? null,
      };
    } catch {
      // Fall through to checkout fallback
    }
  }

  let gitSha = "unknown";
  try {
    gitSha = execSync("git rev-parse --short HEAD", {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();
  } catch {
    gitSha = "unknown";
  }

  return {
    buildInfoPresent: false,
    extensionVersion: options.fallbackVersion ?? "unknown",
    buildId: null,
    bundleHash: null,
    gitSha,
    sourceCommit: null,
    sourceDirty: null,
    builtAt: null,
  };
}
