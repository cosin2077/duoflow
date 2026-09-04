#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { readStableTextFile } from "./read-stable-file.mjs";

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

/**
 * Reads the sibling TypeScript server project (web-assist-server/). The version
 * comes from package.json; the drift hash covers the sorted manifest of every
 * `src/**\/*.ts` file; extraction operates on the concatenated sources.
 */
async function readServerProject(directory) {
  const manifest = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
  if (typeof manifest.version !== "string" || !manifest.version) {
    throw new Error("server package.json version is missing");
  }
  const files = (await walkFiles(path.join(directory, "src"))).sort();
  if (files.length === 0) throw new Error("server src directory is empty");
  const hashes = await Promise.all(
    files.map(async (file) => [
      path.relative(directory, file),
      sha256(await readFile(file, "utf8")),
    ]),
  );
  const sources = await Promise.all(files.map((file) => readFile(file, "utf8")));
  return {
    version: manifest.version,
    fileCount: files.length,
    sha256: sha256(hashes.map(([name, hash]) => `${name}\0${hash}\n`).join("")),
    source: sources.join("\n"),
  };
}

export const UPSTREAM_BASELINE = Object.freeze({
  clientVersion: "0.37.2",
  clientSha256: "e56389592735e4c816e40196d5bc5bc9f2990bbad4449140384ab0b689bf31dd",
  clientToolContractSha256: "6b9a9e14a7c36dc457c26b74843b28aeec6169ac6b4f57e9f6273dad6f573754",
  uiReferenceSha256: "7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df",
  behaviorTestsCount: 38,
  behaviorTestsSha256: "24c6cd42903fb418677f8560beff7fa577999c23787c57bc19fb8525cc7c1942",
  clientTools: [
    "add_element",
    "annotate",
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
    "fetch_url",
    "get_element_text",
    "get_mouse_activity",
    "get_page_html",
    "get_page_text",
    "global_store",
    "go_back",
    "hover_element",
    "inject_css",
    "input_text",
    "manage_annotations",
    "manage_cookies",
    "manage_memory",
    "manage_skills",
    "memo",
    "memorize",
    "navigate",
    "network_log",
    "notify_user",
    "open_tab",
    "page_snapshot",
    "press_key",
    "remove_element",
    "run_js",
    "save_skill",
    "scroll",
    "search_magnet",
    "select_option",
    "set_style",
    "spawn_sub_agent",
    "storage",
    "take_screenshot",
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
    "apiBase",
    "apiKey",
    "autoSteerMax",
    "autoSteerModel",
    "autoSteerOnComplete",
    "autoSteering",
    "compactTimeoutSec",
    "contextWindow",
    "crossTabAutoRun",
    "customSystemPrompt",
    "domToolsEnabled",
    "driveAutoBackup",
    "executionMode",
    "fabPos",
    "globalToolsRaw",
    "historyDisplayMode",
    "hlColor",
    "hlEngine",
    "llmRequestMode",
    "maxConversations",
    "maxTurns",
    "memoryRaw",
    "model",
    "noteColor",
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
    "showUsageStats",
    "siteCustomSystemPrompt",
    "siteMemoryRaw",
    "siteOverrides",
    "siteToolsRaw",
    "visionModel",
    "xlateModel",
  ],
  serverVersion: "0.8.2",
  serverSha256: "dadf2368e0cf658fcb0144015ec2097118fb3b6e2925a06d4a85f6e4f778cc39",
  serverTools: [
    "server_fetch",
    "server_fetch_batch",
    "server_fs_read",
    "server_fs_write",
    "server_info",
    "tts",
  ],
  serverRoutes: [
    "GET /health",
    "GET /health/live",
    "GET /health/ready",
    "GET /metrics",
    "GET /openapi.json",
    "GET /remote-control/clients",
    "GET /remote-control/tasks/:taskId",
    "GET /tools",
    "POST /config/dump",
    "POST /config/load",
    "POST /conversations/dump",
    "POST /conversations/get",
    "POST /conversations/search",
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
    "POST /state/dump",
    "POST /state/load",
    "POST /tts/edge",
  ],
  remoteActions: ["agent.run", "agent.steer", "tab.open_run"],
});

const CLIENT_TOOL_DEFINITION_NAMES = [
  "TOOL_DEFS_BASE",
  "DOM_EDIT_DEFS",
  "TAKE_SCREENSHOT_DEF",
  "RUN_JS_DEF",
  "SAVE_SKILL_DEF",
  "MANAGE_SKILLS_DEF",
  "VAR_STORE_DEFS",
  "GLOBAL_STORE_DEF",
  "CROSS_PAGE_DEF",
  "CREATE_FILE_DEF",
  "VERIFY_HTML_DEF",
  "VERIFY_JS_DEF",
  "MEMORIZE_DEF",
  "MANAGE_MEMORY_DEF",
];

const CLIENT_CAPABILITIES = Object.freeze({
  activityTaskCenter: [
    "CONVERSATION_ACTIVITY_LABELS",
    "deriveConversationActivity",
    "buildTaskCenterSnapshot",
    "wa-task-pane",
  ],
  abortableExecution: ["new AbortController", "withToolTimeout", "controller.signal"],
  attachments: [
    "bindComposerDrop",
    "fileToPendingAtt",
    "buildAttachmentParts",
    "attachmentForTranscript",
  ],
  clipLibrary: ["buildClipEntries", "filterClipEntries", "setLibraryView", "wa-clip-pane"],
  clipReliability: ["conversationAvailable", "sameSite", "原文已变化", "摘录保存失败，记录未修改"],
  conversationContentSearch: [
    "findConversationContentMatch",
    "startConversationContentSearch",
    "wa-conv-snippet",
    "data-conv-status",
  ],
  composerIsolation: ["mainComposerSteerHeld", "inlineComposerSteerHeld"],
  bfcacheLifecycle: ["event && event.persisted", 'window.addEventListener("pageshow"'],
  coordinateClick: ['name: "click_at"', "coord_scale", "coord_space", "origin_x", "origin_y"],
  coordinateClickStability: [
    "clickAtResolution",
    "审批后坐标命中目标已变化",
    "点击前坐标命中目标已变化",
  ],
  dynamicCapabilities: [
    "stableCapabilityHash",
    "toolDescriptorIdentity",
    "runtimePluginEventAllowed",
  ],
  dynamicToolRuntimeDomains: [
    "requestToolRegistration",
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
  untrustedData: ["makeUntrustedEnvelope", "serializeToolResultForApi"],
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

async function hashBehaviorTests(directory) {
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
  const manifest = hashes.map(([name, hash]) => `${name}\0${hash}\n`).join("");
  return { directory: path.resolve(directory), count: names.length, sha256: sha256(manifest) };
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

function topLevelObjectEntries(literal) {
  const entries = new Map();
  let index = 1;
  const end = literal.length - 1;
  const skipTrivia = () => {
    while (index < end) {
      if (/\s|,/u.test(literal[index])) {
        index += 1;
        continue;
      }
      if (literal[index] === "/" && literal[index + 1] === "/") {
        index = literal.indexOf("\n", index + 2);
        if (index < 0) index = end;
        continue;
      }
      if (literal[index] === "/" && literal[index + 1] === "*") {
        const close = literal.indexOf("*/", index + 2);
        index = close < 0 ? end : close + 2;
        continue;
      }
      break;
    }
  };
  while (index < end) {
    skipTrivia();
    if (index >= end) break;
    let key = "";
    if (literal[index] === '"' || literal[index] === "'") {
      const quote = literal[index++];
      while (index < end && literal[index] !== quote) {
        if (literal[index] === "\\") index += 1;
        key += literal[index++] ?? "";
      }
      index += 1;
    } else {
      const match = /^[A-Za-z_$][\w$]*/u.exec(literal.slice(index));
      if (!match) break;
      key = match[0];
      index += key.length;
    }
    while (index < end && /\s/u.test(literal[index])) index += 1;
    if (literal[index] !== ":") break;
    index += 1;
    while (index < end && /\s/u.test(literal[index])) index += 1;
    const valueStart = index;
    let curly = 0;
    let square = 0;
    let round = 0;
    let quote = "";
    let escaped = false;
    let lineComment = false;
    let blockComment = false;
    while (index < end) {
      const character = literal[index];
      const next = literal[index + 1];
      if (lineComment) {
        if (character === "\n") lineComment = false;
        index += 1;
        continue;
      }
      if (blockComment) {
        if (character === "*" && next === "/") {
          blockComment = false;
          index += 2;
        } else index += 1;
        continue;
      }
      if (quote) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === quote) quote = "";
        index += 1;
        continue;
      }
      if (character === "/" && next === "/") {
        lineComment = true;
        index += 2;
        continue;
      }
      if (character === "/" && next === "*") {
        blockComment = true;
        index += 2;
        continue;
      }
      if (character === '"' || character === "'" || character === "`") quote = character;
      else if (character === "{") curly += 1;
      else if (character === "}") curly -= 1;
      else if (character === "[") square += 1;
      else if (character === "]") square -= 1;
      else if (character === "(") round += 1;
      else if (character === ")") round -= 1;
      else if (character === "," && curly === 0 && square === 0 && round === 0) break;
      index += 1;
    }
    entries.set(key, literal.slice(valueStart, index).trim());
    if (literal[index] === ",") index += 1;
  }
  return entries;
}

function stringArray(literal) {
  if (!literal?.trim().startsWith("[")) return [];
  return [...literal.matchAll(/["']([^"']+)["']/gu)].map((match) => match[1]).sort();
}

function toolContractsInDefinitions(source, names) {
  const contracts = [];
  for (const definitionName of names) {
    if (!new RegExp(`\\bconst\\s+${definitionName}\\s*=`, "u").test(source)) continue;
    const literal = extractAssignedLiteral(source, definitionName);
    const tools = [...literal.matchAll(/\bname\s*:\s*["']([a-z][a-z0-9_]*)["']/gu)];
    for (const [toolIndex, match] of tools.entries()) {
      const name = match[1];
      const start = (match.index ?? 0) + match[0].length;
      const end = tools[toolIndex + 1]?.index ?? literal.length;
      const segment = literal.slice(start, end);
      const parametersMatch = /\bparameters\s*:/u.exec(segment);
      let properties = [];
      let required = [];
      const enums = {};
      if (parametersMatch) {
        const parameterStart = segment.indexOf(
          "{",
          parametersMatch.index + parametersMatch[0].length,
        );
        if (parameterStart >= 0) {
          const parameterLiteral = extractAssignedLiteral(
            `const value = ${segment.slice(parameterStart)}`,
            "value",
          );
          const parameterEntries = topLevelObjectEntries(parameterLiteral);
          const propertiesLiteral = parameterEntries.get("properties");
          if (propertiesLiteral?.startsWith("{")) {
            const propertyEntries = topLevelObjectEntries(propertiesLiteral);
            properties = [...propertyEntries.keys()].sort();
            for (const [property, propertyLiteral] of propertyEntries) {
              if (!propertyLiteral.startsWith("{")) continue;
              const enumValues = stringArray(topLevelObjectEntries(propertyLiteral).get("enum"));
              if (enumValues.length > 0) enums[property] = enumValues;
            }
          }
          required = stringArray(parameterEntries.get("required"));
        }
      }
      contracts.push({ name, properties, required, enums });
    }
  }
  return contracts.sort((left, right) => left.name.localeCompare(right.name));
}

function extractSettingsFields(source) {
  const literal = extractAssignedLiteral(source, "DEFAULT_CHAT_SETTINGS");
  return [...literal.slice(1, -1).matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*:/gu)]
    .map((match) => match[1])
    .sort();
}

function extractServerRoutes(source) {
  const routes = new Set();
  const pattern = /\b(?:api|app)\.(get|post)\(\s*`\$\{(?:context\.)?apiMount\}([^`]+)`/gu;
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
  uiReferencePath,
  behaviorTestsDirectory,
  expected = {},
}) {
  const clientSource =
    providedClientSource ??
    (await readStableTextFile(clientPath, {
      validate: (source) => /^\s*\/\/\s*@version\s+[^\s]+\s*$/mu.test(source),
    }));
  const serverProject = await readServerProject(serverDir);
  const serverSource = serverProject.source;
  const [uiReference, behaviorTests] = await Promise.all([
    uiReferencePath === undefined
      ? undefined
      : readFile(uiReferencePath).then((content) => ({
          path: path.resolve(uiReferencePath),
          sha256: sha256(content),
        })),
    behaviorTestsDirectory === undefined ? undefined : hashBehaviorTests(behaviorTestsDirectory),
  ]);
  const toolContracts = toolContractsInDefinitions(clientSource, CLIENT_TOOL_DEFINITION_NAMES);
  const client = {
    path: path.resolve(clientPath),
    version: extractVersion(clientSource, /^\s*\/\/\s*@version\s+([^\s]+)\s*$/mu, "client"),
    internalVersion: extractVersion(
      clientSource,
      /\bconst SCRIPT_VERSION\s*=\s*["']([^"']+)["']/u,
      "client internal",
    ),
    sha256: sha256(clientSource),
    tools: namesInDefinitions(clientSource, CLIENT_TOOL_DEFINITION_NAMES),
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
  const result = await auditUpstreamFiles({
    clientPath: path.resolve(root, "../wuji-bot/tampermonkey.web-assist.js"),
    serverDir: path.resolve(root, "../wuji-bot/web-assist-server"),
    uiReferencePath: path.resolve(root, "../wuji-bot/tampermonkey.web-assist-ui.png"),
    behaviorTestsDirectory: path.resolve(root, "../wuji-bot/test"),
    expected: UPSTREAM_BASELINE,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Upstream audit failed"}\n`);
    process.exitCode = 1;
  });
}
