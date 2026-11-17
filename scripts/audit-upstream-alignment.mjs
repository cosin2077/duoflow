#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { readStableTextFile } from "./read-stable-file.mjs";
import { readPinnedUpstreamSnapshot, upstreamRepository } from "./upstream-snapshot.mjs";

async function walkFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(absolute)));
    else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(absolute);
  }
  return files;
}

const SERVER_SNAPSHOT_ATTEMPTS = 10;

async function readServerProjectSnapshot(directory, readStable) {
  const manifestSource = await readStable(path.join(directory, "package.json"));
  const manifest = JSON.parse(manifestSource);
  if (typeof manifest.version !== "string" || !manifest.version) {
    throw new Error("server package.json version is missing");
  }
  const files = (await walkFiles(path.join(directory, "src"))).sort();
  if (files.length === 0) throw new Error("server src directory is empty");
  const entries = await Promise.all(
    files.map(async (file) => ({
      name: path.relative(directory, file),
      source: await readStable(file),
    })),
  );
  return {
    manifestSource,
    version: manifest.version,
    entries,
  };
}

function serverSnapshotSignature(snapshot) {
  return JSON.stringify({
    manifest: snapshot.manifestSource,
    files: snapshot.entries.map(({ name, source }) => [name, source]),
  });
}

/**
 * Reads the sibling TypeScript server project (web-assist-server/). The version
 * comes from package.json; the drift hash covers the sorted manifest of every
 * `src/**\/*.ts` file; extraction operates on the concatenated sources.
 *
 * Each complete snapshot reads a file once through the stable-file helper and
 * reuses that text for both hashing and extraction. Two equal snapshots freeze
 * the path list and contents together, including files added while reading.
 */
export async function readServerProject(
  directory,
  {
    readStable = readStableTextFile,
    pause = () => new Promise((resolve) => setTimeout(resolve, 20)),
    attempts = SERVER_SNAPSHOT_ATTEMPTS,
  } = {},
) {
  if (!Number.isInteger(attempts) || attempts < 2) {
    throw new TypeError("server snapshots require at least two attempts");
  }
  let previous;
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const current = await readServerProjectSnapshot(directory, readStable);
      if (
        previous !== undefined &&
        serverSnapshotSignature(previous) === serverSnapshotSignature(current)
      ) {
        const hashes = current.entries.map(({ name, source }) => [name, sha256(source)]);
        return {
          version: current.version,
          fileCount: current.entries.length,
          sha256: sha256(hashes.map(([name, hash]) => `${name}\0${hash}\n`).join("")),
          source: current.entries.map(({ source }) => source).join("\n"),
        };
      }
      previous = current;
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      lastError = error;
      previous = undefined;
    }
    if (attempt + 1 < attempts) await pause();
  }
  if (lastError !== undefined) throw lastError;
  throw new Error(`${directory} did not stabilize after ${attempts} snapshots`);
}

export const UPSTREAM_BASELINE = Object.freeze({
  clientVersion: "0.83.0",
  extensionVersion: "0.86.10",
  clientSha256: "da60515d176048ce2b1056a8282c175ce43dc7a8927b01473862aea21103e311",
  clientToolContractSha256: "9e303582eb45908e32c3993ac5b972344594d701cb0328e55a0218d94055f099",
  uiReferenceAbsent: true,
  behaviorTestsCount: 79,
  behaviorTestsSha256: "882285ecd0ff4669984811d54919180bd2059882ce3c34a7eaef30af6eedeed6",
  clientTools: [
    "add_element",
    "analyze_image",
    "ask_user",
    "call_script",
    "call_tool",
    "check_element",
    "click_at",
    "click_element",
    "compact_history",
    "console_logs",
    "copy_text",
    "create_file",
    "create_ui",
    "cross_page",
    "download_file",
    "drag_element",
    "export_conversation",
    "fetch_url",
    "file_system",
    "get_element_text",
    "get_mouse_activity",
    "get_page_html",
    "get_page_text",
    "global_store",
    "go_back",
    "hover_element",
    "inject_css",
    "input_text",
    "llm_process",
    "manage_agent_config",
    "manage_agent_library",
    "manage_annotations",
    "manage_cookies",
    "manage_memory",
    "manage_page_automations",
    "manage_scripts",
    "manage_skill_recording",
    "manage_skills",
    "manage_system_prompt",
    "manage_tools",
    "memo",
    "memorize",
    "monitor",
    "navigate",
    "network_log",
    "notify_user",
    "open_tab",
    "page_snapshot",
    "press_key",
    "read_result",
    "record_reflection",
    "remove_element",
    "render_ui",
    "resolve_text",
    "run_js",
    "scroll",
    "search_magnet",
    "search_tools",
    "select_option",
    "set_style",
    "spawn_sub_agent",
    "storage",
    "take_screenshot",
    "update_agent_status",
    "upload_files",
    "var_clear",
    "var_load",
    "var_save",
    "verify_html",
    "verify_js",
    "wait",
    "wait_for",
    "web_extract",
    "web_search",
  ],
  clientSettingsFields: [
    "agentOperationPointerEnabled",
    "agentOperationPointerPace",
    "apiBase",
    "apiKey",
    "archiveAutoBackup",
    "archiveBackupProvider",
    "autoSteerMax",
    "autoSteerModel",
    "autoSteerOnComplete",
    "autoSteerPrompt",
    "autoSteering",
    "compactTimeoutSec",
    "contextWindow",
    "contextWindowByModel",
    "contextWindowModelKey",
    "conversationExportFormat",
    "conversationExportIncludeAttachments",
    "conversationExportIncludeExecution",
    "crossTabAutoRun",
    "customSystemPrompt",
    "domToolsEnabled",
    "executionMode",
    "defaultConversationExecutionMode",
    "fabPos",
    "fullAccessEnabled",
    "globalToolsRaw",
    "historyDisplayMode",
    "hlColor",
    "hlEngine",
    "holdToExplainEnabled",
    "llmHeaders",
    "llmRequestMode",
    "llmRequestRecordingEnabled",
    "maxConversations",
    "maxOutputTokens",
    "maxTurns",
    "memoryRaw",
    "memoryRecordsRaw",
    "model",
    "miniAnswerExpanded",
    "miniHudPos",
    "noteColor",
    "panelOpacity",
    "panelPos",
    "panelSize",
    "reasoningBankEnabled",
    "resumePending",
    "runJsEnabled",
    "searchApiKey",
    "selHighlightKey",
    "selNoteKey",
    "selTranslateKey",
    "serverAuthMode",
    "serverPassword",
    "serverToken",
    "serverUrl",
    "serverUsername",
    "settingsDensity",
    "shortcutKey",
    "shotKey",
    "shotMode",
    "showAdvancedSettings",
    "showUsageStats",
    "siteCustomSystemPrompt",
    "siteMemoryRaw",
    "siteMemoryRecordsRaw",
    "siteOverrides",
    "siteToolsRaw",
    "starterTemplates",
    "trajectoryEnabled",
    "trajectoryMaxMiB",
    "trajectoryRetentionDays",
    "trajectoryScope",
    "uiMode",
    "visionModel",
    "xlateModel",
  ],
  serverVersion: "0.23.0",
  serverSha256: "ec71c0c71738b53138378356c08d4717f030be508047465bad15f71e977fed25",
  serverTools: [
    "server_fetch",
    "server_fetch_batch",
    "server_fs_read",
    "server_fs_write",
    "server_info",
    "server_shell",
    "tts",
  ],
  serverRoutes: [
    "DELETE /backups/snapshots/:id",
    "GET /backups/chunks/:hash",
    "GET /backups/snapshots",
    "GET /backups/snapshots/:id",
    "GET /drive/oauth/callback",
    "GET /drive/oauth/poll",
    "GET /health",
    "GET /health/live",
    "GET /health/ready",
    "GET /metrics",
    "GET /openapi.json",
    "GET /remote-control/clients",
    "GET /remote-control/tasks/:taskId",
    "GET /tools",
    "POST /fetch",
    "POST /fetch-batch",
    "POST /fs/read",
    "POST /fs/write",
    "POST /remote-control/clients/disconnect",
    "POST /remote-control/pull",
    "POST /remote-control/tasks",
    "POST /remote-control/tasks/:taskId/accept",
    "POST /remote-control/tasks/:taskId/cancel",
    "POST /remote-control/tasks/:taskId/event",
    "POST /remote-control/tasks/:taskId/handoff",
    "POST /remote-control/tasks/:taskId/navigate",
    "POST /remote-control/tasks/:taskId/open",
    "POST /remote-control/tasks/:taskId/resume",
    "POST /tts/edge",
    "POST /backups/chunks/:hash",
    "POST /backups/chunks/check",
    "POST /backups/snapshots",
    "POST /drive/oauth/refresh",
    "POST /drive/oauth/start",
    "POST /vps/approvals/:approvalId/approve",
    "POST /vps/approvals/:approvalId/deny",
    "POST /vps/exec",
  ],
  remoteActions: ["agent.run", "agent.steer", "tab.open_run"],
});

const CLIENT_TOOL_DEFINITION_NAMES = [
  "TOOL_DEFS_BASE",
  "DOM_EDIT_DEFS",
  "TAKE_SCREENSHOT_DEF",
  "ANALYZE_IMAGE_DEF",
  "RUN_JS_DEF",
  "SAVE_SKILL_DEF",
  "MANAGE_SKILLS_DEF",
  "LIFECYCLE_HOOK_DEF",
  "EXPORT_CONVERSATION_DEF",
  "VAR_STORE_DEFS",
  "GLOBAL_STORE_DEF",
  "CROSS_PAGE_DEF",
  "CREATE_FILE_DEF",
  "VERIFY_HTML_DEF",
  "VERIFY_JS_DEF",
  "AGENT_STATUS_DEF",
  "MEMORIZE_DEF",
  "MANAGE_MEMORY_DEF",
  "MANAGE_TOOLS_DEF",
  "MANAGE_SYSTEM_PROMPT_DEF",
  "MANAGE_SCRIPTS_DEF",
  "CALL_SCRIPT_DEF",
  "RECORD_REFLECTION_DEF",
];

const CLIENT_CAPABILITIES = Object.freeze({
  activityTaskCenter: [
    "CONVERSATION_ACTIVITY_LABELS",
    "deriveConversationActivity",
    "buildTaskCenterSnapshot",
    "wa-task-pane",
  ],
  abortableExecution: ["new AbortController", "withToolTimeout", "controller.signal"],
  independentMonitoring: ["createMonitorRuntime", 'name: "monitor"'],
  originalImageAnalysis: ["ANALYZE_IMAGE_DEF", "readBytes", "requireCompleteOutput: true"],
  boundedOutputRecovery: ["MAX_OUTPUT_LIMIT_RECOVERIES", "output-limit-recovery"],
  attachments: [
    "bindComposerDrop",
    "fileToPendingAtt",
    "buildAttachmentParts",
    "attachmentForTranscript",
  ],
  clipLibrary: ["buildClipEntries", "filterClipEntries", "setLibraryView", "wa-clip-pane"],
  clipReliability: ["conversationAvailable", "sameSite", "原文已变化"],
  conversationContentSearch: ["startConversationContentSearch", "wa-conv-snippet"],
  composerIsolation: ["mainComposerSteerHeld", "inlineComposerSteerHeld"],
  bfcacheLifecycle: ["event && event.persisted", 'window.addEventListener("pageshow"'],
  coordinateClick: ['name: "click_at"', "coord_scale", "coord_space", "origin_x", "origin_y"],
  coordinateClickStability: [
    "clickAtResolution",
    "审批后坐标命中目标已变化",
    "点击前坐标命中目标已变化",
  ],
  dynamicCapabilities: ["stableCapabilityHash", "toolDescriptorIdentity", "createUiContext"],
  dynamicToolRuntimeDomains: [
    // 0.62.x exposes registration through the page bridge and the persisted
    // site-tool compiler; the older requestToolRegistration helper no longer
    // exists in the upstream userscript.
    "buildSiteToolRegistrationManifest",
    "normalizeCustomToolRuntime",
    'runtime === "privileged"',
    'runtime === "page"',
  ],
  highDefinitionScreenshots: ["hdUrl", "meta.hdUrl || shotDataUrl"],
  leaseConflictClassification: [
    '"local-acquiring"',
    '"local-lease"',
    "classifyConversationLeaseFailure",
  ],
  mouseActivity: ["get_mouse_activity", "recordMouseTrail", "MOUSE_TRAIL_LIMIT"],
  multiKeySearch: [
    "anySearchKeys",
    "anySearchFetch",
    "res.status === 401 || res.status === 403 || res.status === 429",
  ],
  navigationRecovery: ["parseNavigableUrl", "prepareNavigationRecovery", "samePageAnchor"],
  persistentNotices: ['role: "notice"', "options.persist", "pc-system-error"],
  persistentActionToasts: [
    "options.persistent === true",
    "options.action",
    "dataset.toastKey",
    "pc-toast-action",
  ],
  responsiveAgentSurfaces: [
    "avoidAgentShellOverlap",
    "clampFloatingToViewport",
    "pc-empty-state",
    "focusContent: false",
  ],
  recoveryDiagnostics: [
    "runPendingTaskResumeBatch",
    "observeNavigationResumeRun",
    "scheduleAutoSteer",
    "startBootChat",
  ],
  runFinalization: ["finalizeRunStorageWithin", "RUN_FINALIZE_TIMEOUT_MS", "abandonLease"],
  settingsDensity: ["normalizeSettingsDensity", "data-settings-density", "settingsDensity"],
  settingsDiscovery: [
    "SETTINGS_CATEGORIES",
    "pc-settings-search",
    "pc-settings-advanced",
    "data-settings-category-target",
  ],
  perSiteProviderSettings: [
    "PER_SITE_SETTING_KEYS",
    "saveSettingsFromUi",
    "setupSiteOverrideControls",
    "pc-site-toggle",
  ],
  settingsSaveFailure: [
    "setSettingsSaveStatus",
    "配置保存失败，请重试",
    "连接成功，但配置保存失败，请重试",
  ],
  settingsSecretVisibility: [
    "bindSettingsSecretVisibility",
    "resetSettingsSecretVisibility",
    "pc-secret-toggle",
  ],
  stoppingFeedback: ["st.stopping", '"停止中…"'],
  emptyConversationPrompts: ["总结当前页", "提取要点", "解释页面"],
  settingsCloseLibrary: ["function openSettings()", "closeConvList();"],
  toolRuntime: ["registerTool", "executeToolCall", "toolDescriptorIdentity"],
  untrustedData: ["formatPromptMarkup", "stringifyUntrustedEnvelope"],
  verifiedClicks: ["beginClickEffectObservation", "effectProbe.verify()", "navigation_pending"],
});

const SERVER_CAPABILITIES = Object.freeze({
  absoluteFetchDeadline: [
    "withinDeadline",
    "if (Date.now() >= deadline)",
    "deadlineTimer = setTimeout",
  ],
  authFile: ["--auth-file", "WA_AUTH_FILE", "AUTH_FILE"],
  boundedRedirects: ["FETCH_MAX_REDIRECTS = 5", "new URL(location, parsed).href"],
  failClosedAuthFile: ["authFileExplicit", "鉴权文件必须包含至少一个用户"],
  ipv6GlobalUnicast: ['ipv6InCidr(value, "2000::", 3)', '["100:0:0:1::", 64]', '["3fff::", 20]'],
  noStoreJson: ['reply.header("cache-control", "no-store")'],
  perUserFileRoots: ['files: multiUser ? path.join(base, "files") : root'],
  redactedRequestLogging: [
    "request.log.error({ err: error",
    'reply.header("cache-control", "no-store")',
  ],
  sensitiveFileProtection: ["#isSensitive", "拒绝访问 Server 敏感文件"],
  ssrfProtection: ["resolvePublicAddresses", "isPublicIp", "resolveAddresses"],
  truncatedFetch: ["truncated = true", "truncated: result.truncated"],
});

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function readBehaviorTestSnapshot(directory) {
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter(
      (entry) => entry.isFile() && /^tampermonkey\.web-assist.*\.test\.mjs$/u.test(entry.name),
    )
    .map(({ name }) => name)
    .sort();
  const hashes = await Promise.all(
    names.map(async (name) => [
      name,
      sha256(
        await readStableTextFile(path.join(directory, name), {
          validate: (source) => source.trim().length > 0,
        }),
      ),
    ]),
  );
  return { names, hashes };
}

function behaviorTestSnapshotSignature(snapshot) {
  return snapshot.hashes.map(([name, hash]) => `${name}\0${hash}\n`).join("");
}

async function hashBehaviorTests(directory) {
  let previous;
  for (let attempt = 0; attempt < SERVER_SNAPSHOT_ATTEMPTS; attempt += 1) {
    const current = await readBehaviorTestSnapshot(directory);
    if (
      previous !== undefined &&
      behaviorTestSnapshotSignature(previous) === behaviorTestSnapshotSignature(current)
    ) {
      return {
        directory: path.resolve(directory),
        count: current.names.length,
        sha256: sha256(behaviorTestSnapshotSignature(current)),
      };
    }
    previous = current;
    if (attempt + 1 < SERVER_SNAPSHOT_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error(
    `${directory} behavior test manifest did not stabilize after ${SERVER_SNAPSHOT_ATTEMPTS} snapshots`,
  );
}

function requiredCapabilities(source, definitions) {
  return Object.fromEntries(
    Object.entries(definitions).map(([name, markers]) => [
      name,
      markers.every((marker) => source.includes(marker)),
    ]),
  );
}

function extractVersion(source, pattern, label) {
  const version = source.match(pattern)?.[1];
  if (!version) throw new Error(`${label} version is missing`);
  return version;
}

function extractAssignedLiteral(source, name) {
  const assignment = new RegExp(`\\bconst\\s+${name}\\s*=`, "u").exec(source);
  if (!assignment) throw new Error(`${name} is missing`);
  const start = source.slice(assignment.index + assignment[0].length).search(/[[{]/u);
  if (start < 0) throw new Error(`${name} literal is missing`);
  const absoluteStart = assignment.index + assignment[0].length + start;
  const opening = source[absoluteStart];
  const closing = opening === "[" ? "]" : "}";
  let depth = 0;
  let quote = "";
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = absoluteStart; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (lineComment) {
      if (character === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (character === "*" && next === "/") {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "/" && next === "/") {
      lineComment = true;
      index += 1;
      continue;
    }
    if (character === "/" && next === "*") {
      blockComment = true;
      index += 1;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === opening) depth += 1;
    else if (character === closing) {
      depth -= 1;
      if (depth === 0) return source.slice(absoluteStart, index + 1);
    }
  }
  throw new Error(`${name} literal is unterminated`);
}

function namesInDefinitions(source, names) {
  return [
    ...new Set(
      names.flatMap((name) =>
        new RegExp(`\\bconst\\s+${name}\\s*=`, "u").test(source)
          ? [
              ...extractAssignedLiteral(source, name).matchAll(
                /\bname\s*:\s*["']([a-z][a-z0-9_]*)["']/gu,
              ),
            ].map((match) => match[1])
          : [],
      ),
    ),
  ].sort();
}

function staticPropertyName(name, sourceFile, label) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  throw new Error(`${label} has a non-static property name at ${name.getText(sourceFile)}`);
}

function staticLiteral(node, sourceFile, label, bindings = new Map(), resolving = new Set()) {
  if (!node) throw new Error(`${label} is missing`);
  if (ts.isParenthesizedExpression(node)) {
    return staticLiteral(node.expression, sourceFile, label, bindings, resolving);
  }
  if (ts.isElementAccessExpression(node)) {
    const value = staticLiteral(node.expression, sourceFile, label, bindings, resolving);
    const key = staticLiteral(node.argumentExpression, sourceFile, label, bindings, resolving);
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key))
      throw new Error(`${label} references a non-static element`);
    return value[key];
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const access = node.expression;
    if (
      ts.isIdentifier(access.expression) &&
      access.expression.text === "Object" &&
      !bindings.has("Object") &&
      node.arguments.length === 1
    ) {
      const value = staticLiteral(node.arguments[0], sourceFile, label, bindings, resolving);
      if (
        access.name.text === "entries" &&
        value &&
        typeof value === "object" &&
        !Array.isArray(value)
      )
        return Object.entries(value);
      if (
        access.name.text === "fromEntries" &&
        Array.isArray(value) &&
        value.every(
          (entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string",
        )
      )
        return Object.fromEntries(value);
    }
    if (access.name.text === "map" && node.arguments.length === 1) {
      const values = staticLiteral(access.expression, sourceFile, label, bindings, resolving);
      const callback = node.arguments[0];
      if (
        !Array.isArray(values) ||
        values.length > 1000 ||
        !ts.isArrowFunction(callback) ||
        callback.parameters.length !== 1 ||
        ts.isBlock(callback.body)
      )
        throw new Error(`${label} has a non-static map`);
      const parameter = callback.parameters[0].name;
      if (
        !ts.isArrayBindingPattern(parameter) ||
        parameter.elements.some(
          (element) =>
            !ts.isBindingElement(element) ||
            !ts.isIdentifier(element.name) ||
            element.initializer ||
            element.dotDotDotToken,
        )
      )
        throw new Error(`${label} has an unsupported map parameter`);
      return values.map((entry) => {
        if (!Array.isArray(entry)) throw new Error(`${label} has a non-array map entry`);
        const locals = new Map(bindings);
        parameter.elements.forEach((element, index) => {
          const value = entry[index];
          if (typeof value !== "string" && typeof value !== "number")
            throw new Error(`${label} has a non-primitive map binding`);
          locals.set(
            element.name.text,
            typeof value === "string"
              ? ts.factory.createStringLiteral(value)
              : ts.factory.createNumericLiteral(value),
          );
        });
        return staticLiteral(callback.body, sourceFile, label, locals, new Set(resolving));
      });
    }
  }
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "Set" &&
    node.arguments?.length === 1
  ) {
    if (bindings.has("Set")) throw new Error(`${label} references a shadowed Set constructor`);
    const values = staticLiteral(node.arguments[0], sourceFile, label, bindings, resolving);
    if (
      !Array.isArray(values) ||
      values.some((value) => value !== null && typeof value === "object")
    )
      throw new Error(`${label} has a non-primitive static Set`);
    return [...new Set(values)];
  }
  if (ts.isPropertyAccessExpression(node)) {
    const object = staticLiteral(node.expression, sourceFile, label, bindings, resolving);
    if (
      !object ||
      typeof object !== "object" ||
      Array.isArray(object) ||
      !Object.hasOwn(object, node.name.text)
    )
      throw new Error(`${label} references a non-static property`);
    return object[node.name.text];
  }
  if (ts.isObjectLiteralExpression(node)) {
    const value = {};
    for (const property of node.properties) {
      if (ts.isShorthandPropertyAssignment(property) && !property.objectAssignmentInitializer) {
        value[property.name.text] = staticLiteral(
          property.name,
          sourceFile,
          label,
          bindings,
          resolving,
        );
        continue;
      }
      if (ts.isSpreadAssignment(property)) {
        const spread = staticLiteral(
          property.expression,
          sourceFile,
          `${label}...${property.expression.getText(sourceFile)}`,
          bindings,
          resolving,
        );
        if (spread === null || typeof spread !== "object" || Array.isArray(spread)) {
          throw new Error(
            `${label} contains a non-object spread at ${property.getText(sourceFile)}`,
          );
        }
        Object.assign(value, spread);
        continue;
      }
      if (!ts.isPropertyAssignment(property)) {
        throw new Error(
          `${label} contains a non-static property at ${property.getText(sourceFile)}`,
        );
      }
      const key = staticPropertyName(property.name, sourceFile, label);
      value[key] = staticLiteral(
        property.initializer,
        sourceFile,
        `${label}.${key}`,
        bindings,
        resolving,
      );
    }
    return value;
  }
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.flatMap((element, index) => {
      if (ts.isSpreadElement(element)) {
        const value = staticLiteral(
          element.expression,
          sourceFile,
          `${label}[${index}]`,
          bindings,
          resolving,
        );
        if (!Array.isArray(value)) throw new Error(`${label}[${index}] is a non-array spread`);
        return value;
      }
      return [staticLiteral(element, sourceFile, `${label}[${index}]`, bindings, resolving)];
    });
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let value = node.head.text;
    for (const span of node.templateSpans) {
      const expression = staticLiteral(span.expression, sourceFile, label, bindings, resolving);
      if (
        expression !== null &&
        typeof expression !== "string" &&
        typeof expression !== "number" &&
        typeof expression !== "boolean"
      ) {
        throw new Error(`${label} has a non-primitive template expression`);
      }
      value += String(expression) + span.literal.text;
    }
    return value;
  }
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const value = staticLiteral(node.operand, sourceFile, label, bindings, resolving);
    if (typeof value !== "number") throw new Error(`${label} has a non-numeric negative value`);
    return -value;
  }
  if (ts.isIdentifier(node)) {
    if (node.text === "undefined") return undefined;
    const binding = bindings.get(node.text);
    if (!binding) throw new Error(`${label} references unknown identifier ${node.text}`);
    if (resolving.has(node.text)) throw new Error(`${label} has a circular constant reference`);
    resolving.add(node.text);
    try {
      return staticLiteral(binding, sourceFile, node.text, bindings, resolving);
    } finally {
      resolving.delete(node.text);
    }
  }
  throw new Error(`${label} is not a static literal at ${node.getText(sourceFile)}`);
}

function findStaticDefinitions(source, names) {
  const sourceFile = ts.createSourceFile(
    "upstream-userscript.js",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const wanted = new Set(names);
  const bindings = new Map();
  const definitions = new Map();
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.initializer) {
        if (wanted.has(node.name.text) && bindings.has(node.name.text)) {
          throw new Error(`${node.name.text} is declared more than once`);
        }
        bindings.set(node.name.text, node.initializer);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  for (const name of names) {
    const initializer = bindings.get(name);
    if (initializer !== undefined) {
      definitions.set(name, staticLiteral(initializer, sourceFile, name, bindings));
    }
  }
  return { definitions, sourceFile };
}

function normalizeSchemaValue(value, key = "") {
  if (Array.isArray(value)) {
    const normalized = value.map((item) => normalizeSchemaValue(item));
    if (key === "enum" || key === "required") {
      return [...normalized].sort((left, right) => String(left).localeCompare(String(right)));
    }
    return normalized;
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([entryKey, entryValue]) => [entryKey, normalizeSchemaValue(entryValue, entryKey)]),
    );
  }
  return value;
}

export function toolContractsInDefinitions(source, names) {
  const selectedNames =
    names ??
    (/\bfunction rebuildToolRegistry\s*\(/u.test(source)
      ? ["staticDefinitions", "DOM_EDIT_DEFS", "RUN_JS_DEF", "TOOL_DISCOVERY_DEFS"]
      : CLIENT_TOOL_DEFINITION_NAMES);
  const { definitions } = findStaticDefinitions(source, selectedNames);
  const contracts = [];
  for (const definitionName of selectedNames) {
    const value = definitions.get(definitionName);
    if (value === undefined) continue;
    const entries = Array.isArray(value) ? value : [value];
    for (const [index, entry] of entries.entries()) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error(`${definitionName}[${index}] is not a tool definition object`);
      }
      const fn = entry.function;
      if (fn === null || typeof fn !== "object" || Array.isArray(fn)) {
        throw new Error(`${definitionName}[${index}].function is missing`);
      }
      if (typeof fn.name !== "string" || !/^[a-z][a-z0-9_]*$/u.test(fn.name)) {
        throw new Error(`${definitionName}[${index}].function.name is missing or invalid`);
      }
      const schema = normalizeSchemaValue(
        fn.parameters === undefined ? {} : fn.parameters,
        "parameters",
      );
      if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
        throw new Error(`${fn.name}.parameters is not an object schema`);
      }
      const properties =
        schema.properties !== null &&
        typeof schema.properties === "object" &&
        !Array.isArray(schema.properties)
          ? Object.keys(schema.properties).sort()
          : [];
      const required = Array.isArray(schema.required) ? schema.required : [];
      const enums = {};
      for (const property of properties) {
        const propertySchema = schema.properties[property];
        if (
          propertySchema !== null &&
          typeof propertySchema === "object" &&
          !Array.isArray(propertySchema) &&
          Array.isArray(propertySchema.enum)
        ) {
          enums[property] = propertySchema.enum;
        }
      }
      contracts.push({ name: fn.name, properties, required, enums, schema });
    }
  }
  return contracts.sort((left, right) => left.name.localeCompare(right.name));
}

export function extractSettingsFields(source) {
  const literal = extractAssignedLiteral(source, "DEFAULT_CHAT_SETTINGS");
  const fields = [
    ...[...literal.slice(1, -1).matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*:/gu)].map(
      (match) => match[1],
    ),
    ...[...source.matchAll(/\bDEFAULT_CHAT_SETTINGS\.([A-Za-z_$][\w$]*)\s*=/gu)].map(
      (match) => match[1],
    ),
  ];
  return [...new Set(fields)].sort();
}

function extractServerRoutes(source) {
  const routes = new Set();
  const pattern =
    /\b(?:api|app)\.(get|post|put|delete)\(\s*`\$\{(?:context\.)?apiMount\}([^`]+)`/gu;
  for (const match of source.matchAll(pattern)) {
    const method = match[1].toUpperCase();
    const route = match[2].trim();
    if (route === "/" || route === "/*") continue;
    routes.add(`${method} ${route}`);
  }
  return [...routes].sort();
}

function extractRemoteActions(source) {
  const declaration = source.match(/\btype\s+RemoteAction\s*=\s*([^;]+);/u);
  if (!declaration) throw new Error("server remote actions are missing");
  return [...declaration[1].matchAll(/"([^"]+)"/gu)].map((match) => match[1]).sort();
}

function assertExpected(label, actual, expected) {
  if (expected !== undefined && actual !== expected) {
    throw new Error(`${label} drift: expected ${expected}, received ${actual}`);
  }
}

function assertExpectedList(label, actual, expected) {
  if (expected === undefined) return;
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const missing = expected.filter((item) => !actualSet.has(item));
  const unexpected = actual.filter((item) => !expectedSet.has(item));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `${label} drift: missing [${missing.join(", ")}], unexpected [${unexpected.join(", ")}]`,
    );
  }
}

export async function auditUpstreamFiles({
  clientPath,
  clientSource: providedClientSource,
  serverDir,
  serverProject: providedServerProject,
  uiReference: providedUiReference,
  behaviorTests: providedBehaviorTests,
  uiReferencePath,
  behaviorTestsDirectory,
  expected = {},
}) {
  const clientSource =
    providedClientSource ??
    (await readStableTextFile(clientPath, {
      validate: (source) => /^\s*\/\/\s*@version\s+[^\s]+\s*$/mu.test(source),
    }));
  const serverProject = providedServerProject ?? (await readServerProject(serverDir));
  const serverSource = serverProject.source;
  const [uiReference, behaviorTests] = await Promise.all([
    providedUiReference ??
      (uiReferencePath === undefined
        ? undefined
        : readFile(uiReferencePath).then((content) => ({
            path: path.resolve(uiReferencePath),
            sha256: sha256(content),
          }))),
    providedBehaviorTests ??
      (behaviorTestsDirectory === undefined
        ? undefined
        : hashBehaviorTests(behaviorTestsDirectory)),
  ]);
  const toolContracts = toolContractsInDefinitions(clientSource);
  const client = {
    path: path.resolve(clientPath),
    version: extractVersion(clientSource, /^\s*\/\/\s*@version\s+([^\s]+)\s*$/mu, "client"),
    internalVersion: extractVersion(
      clientSource,
      /\bconst SCRIPT_VERSION\s*=\s*["']([^"']+)["']/u,
      "client internal",
    ),
    sha256: sha256(clientSource),
    tools: toolContracts.map(({ name }) => name),
    toolContracts,
    toolContractSha256: sha256(JSON.stringify(toolContracts)),
    settingsFields: extractSettingsFields(clientSource),
    capabilities: requiredCapabilities(clientSource, CLIENT_CAPABILITIES),
  };
  const server = {
    path: path.resolve(serverDir),
    version: serverProject.version,
    fileCount: serverProject.fileCount,
    sha256: serverProject.sha256,
    tools: namesInDefinitions(serverSource, ["TOOL_DEFINITIONS"]),
    routes: extractServerRoutes(serverSource),
    remoteActions: extractRemoteActions(serverSource),
    capabilities: {
      edgeTts: /\bclass EdgeTtsAdapter\b/u.test(serverSource),
      remoteToolMetadata:
        /\bxWebAssist\s*:\s*\{[^}]*\brisk\s*:/u.test(serverSource) &&
        /\bxWebAssist\s*:\s*\{[^}]*\boutputTrust\s*:/u.test(serverSource) &&
        /\bxWebAssist\s*:\s*\{[^}]*\btimeoutMs\s*:/u.test(serverSource),
      ...requiredCapabilities(serverSource, SERVER_CAPABILITIES),
    },
  };
  const warnings = [];
  if (client.version !== client.internalVersion) {
    warnings.push({
      code: "client.internalVersionMismatch",
      internalVersion: client.internalVersion,
      metadataVersion: client.version,
    });
  }
  const missing = [
    ...Object.entries(client.capabilities)
      .filter(([, present]) => !present)
      .map(([name]) => `client.${name}`),
    ...Object.entries(server.capabilities)
      .filter(([, present]) => !present)
      .map(([name]) => `server.${name}`),
  ];
  if (missing.length > 0) throw new Error(`missing capabilities: ${missing.join(", ")}`);
  assertExpected("client version", client.version, expected.clientVersion);
  assertExpected("client SHA-256", client.sha256, expected.clientSha256);
  assertExpected(
    "client tool contract SHA-256",
    client.toolContractSha256,
    expected.clientToolContractSha256,
  );
  assertExpectedList("client tools", client.tools, expected.clientTools);
  assertExpectedList(
    "client settings fields",
    client.settingsFields,
    expected.clientSettingsFields,
  );
  assertExpected("server version", server.version, expected.serverVersion);
  assertExpected("server SHA-256", server.sha256, expected.serverSha256);
  assertExpectedList("server tools", server.tools, expected.serverTools);
  assertExpectedList("server routes", server.routes, expected.serverRoutes);
  assertExpectedList("server remote actions", server.remoteActions, expected.remoteActions);
  if (expected.uiReferenceAbsent === true && uiReference !== undefined) {
    throw new Error("UI reference unexpectedly present");
  }
  // Both baseline shapes must close. A baseline that pins the reference hash cannot
  // silently pass when the snapshot simply omitted the file: without this, switching
  // the baseline to "required" would degrade into an assertion that never runs.
  if (expected.uiReferenceSha256 !== undefined && uiReference === undefined) {
    throw new Error("UI reference is required by the baseline but missing from the snapshot");
  }
  if (uiReference !== undefined) {
    assertExpected("UI reference SHA-256", uiReference.sha256, expected.uiReferenceSha256);
  }
  if (behaviorTests !== undefined) {
    assertExpected("behavior tests count", behaviorTests.count, expected.behaviorTestsCount);
    assertExpected("behavior tests SHA-256", behaviorTests.sha256, expected.behaviorTestsSha256);
  }
  return {
    client,
    server,
    ...(uiReference === undefined ? {} : { uiReference }),
    ...(behaviorTests === undefined ? {} : { behaviorTests }),
    warnings,
  };
}

async function main() {
  const root = process.cwd();
  const snapshot = await readPinnedUpstreamSnapshot(root);
  const repository = await upstreamRepository(root);
  const inputs = process.argv.includes("--live")
    ? {
        clientPath: path.join(repository, "userscript/tampermonkey.web-assist.js"),
        serverDir: repository,
        ...(existsSync(path.join(repository, "userscript/assets/tampermonkey.web-assist-ui.png"))
          ? {
              uiReferencePath: path.join(
                repository,
                "userscript/assets/tampermonkey.web-assist-ui.png",
              ),
            }
          : {}),
        behaviorTestsDirectory: path.join(repository, "userscript/test"),
      }
    : snapshot;
  const result = await auditUpstreamFiles({ ...inputs, expected: UPSTREAM_BASELINE });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Upstream audit failed"}\n`);
    process.exitCode = 1;
  });
}
