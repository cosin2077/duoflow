import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const moduleUrl = new URL("./audit-upstream-alignment.mjs", import.meta.url);

async function loadAuditModule() {
  return import(moduleUrl.href).catch(() => ({}));
}

async function withFixture(run) {
  const directory = await mkdtemp(path.join(tmpdir(), "web-assist-upstream-audit-"));
  const clientPath = path.join(directory, "tampermonkey.web-assist.js");
  const serverDir = path.join(directory, "web-assist-server");
  const uiReferencePath = path.join(directory, "tampermonkey.web-assist-ui.png");
  const behaviorTestsDirectory = path.join(directory, "test");
  await writeFile(
    clientPath,
    [
      "// @version      0.23.0",
      'const SCRIPT_VERSION = "0.23.0";',
      "createMonitorRuntime",
      'name: "monitor"',
      "ANALYZE_IMAGE_DEF",
      "readBytes",
      "requireCompleteOutput: true",
      "MAX_OUTPUT_LIMIT_RECOVERIES",
      "output-limit-recovery",
      "bindComposerDrop",
      "fileToPendingAtt",
      "buildAttachmentParts",
      "attachmentForTranscript",
      "buildClipEntries",
      "filterClipEntries",
      "setLibraryView",
      "wa-clip-pane",
      "conversationAvailable",
      "sameSite",
      "原文已变化",
      "摘录保存失败，记录未修改",
      "CONVERSATION_ACTIVITY_LABELS",
      "deriveConversationActivity",
      "buildTaskCenterSnapshot",
      "wa-task-pane",
      "findConversationContentMatch",
      "startConversationContentSearch",
      "wa-conv-snippet",
      "data-conv-status",
      "get_mouse_activity",
      "recordMouseTrail",
      "MOUSE_TRAIL_LIMIT",
      "anySearchKeys",
      "anySearchFetch",
      "res.status === 401 || res.status === 403 || res.status === 429",
      "registerTool",
      "executeToolCall",
      "withToolTimeout",
      "makeUntrustedEnvelope",
      "formatPromptMarkup",
      "stringifyUntrustedEnvelope",
      "serializeToolResultForApi",
      "stableCapabilityHash",
      "toolDescriptorIdentity",
      "createUiContext",
      "buildSiteToolRegistrationManifest",
      "normalizeCustomToolRuntime",
      'runtime === "privileged"',
      'runtime === "page"',
      "parseNavigableUrl",
      "prepareNavigationRecovery",
      "samePageAnchor",
      "event && event.persisted",
      'window.addEventListener("pageshow"',
      'name: "click_at"',
      "coord_scale",
      "coord_space",
      "origin_x",
      "origin_y",
      "clickAtResolution",
      "审批后坐标命中目标已变化",
      "点击前坐标命中目标已变化",
      "hdUrl",
      "meta.hdUrl || shotDataUrl",
      "finalizeRunStorageWithin",
      "RUN_FINALIZE_TIMEOUT_MS",
      "abandonLease",
      '"local-acquiring"',
      '"local-lease"',
      "classifyConversationLeaseFailure",
      "st.stopping",
      '"停止中…"',
      "beginClickEffectObservation",
      "effectProbe.verify()",
      "navigation_pending",
      'role: "notice"',
      "options.persist",
      "pc-system-error",
      "options.persistent === true",
      "options.action",
      "dataset.toastKey",
      "pc-toast-action",
      "avoidAgentShellOverlap",
      "clampFloatingToViewport",
      "pc-empty-state",
      "focusContent: false",
      "normalizeSettingsDensity",
      "data-settings-density",
      "SETTINGS_CATEGORIES",
      "pc-settings-search",
      "pc-settings-advanced",
      "data-settings-category-target",
      "PER_SITE_SETTING_KEYS",
      "saveSettingsFromUi",
      "setupSiteOverrideControls",
      "pc-site-toggle",
      "runPendingTaskResumeBatch",
      "observeNavigationResumeRun",
      "scheduleAutoSteer",
      "startBootChat",
      "setSettingsSaveStatus",
      "配置保存失败，请重试",
      "连接成功，但配置保存失败，请重试",
      "bindSettingsSecretVisibility",
      "resetSettingsSecretVisibility",
      "pc-secret-toggle",
      "总结当前页",
      "提取要点",
      "解释页面",
      "function openSettings()",
      "closeConvList();",
      "new AbortController()",
      "controller.signal",
      "mainComposerSteerHeld",
      "inlineComposerSteerHeld",
      'const DEFAULT_CHAT_SETTINGS = { apiBase: "", model: "", maxTurns: 300, settingsDensity: "medium" };\nDEFAULT_CHAT_SETTINGS.showAdvancedSettings = false;',
      'const TOOL_DEFS_BASE = [{ function: { name: "page_snapshot", parameters: { type: "object", properties: {}, required: [] } } }];',
      'const RUN_JS_DEF = { function: { name: "run_js", parameters: { type: "object", properties: { world: { type: "string", enum: ["MAIN", "ISOLATED"] }, code: { type: "string" } }, required: ["code"] } } };',
      "// ---- D3.2 内置操作工具",
      'const VAR_STORE_DEFS = [{ function: { name: "var_save" } }];',
      'const MEMORIZE_DEF = { function: { name: "memorize" } };',
      "// ---------- D4. 截图引擎",
    ].join("\n"),
  );
  await mkdir(path.join(serverDir, "src"), { recursive: true });
  await writeFile(
    path.join(serverDir, "package.json"),
    JSON.stringify({ name: "web-assist-server", version: "0.8.2" }),
  );
  await writeFile(
    path.join(serverDir, "src", "index.ts"),
    [
      "const FETCH_MAX_REDIRECTS = 5;",
      "const AUTH_FILE = process.env.WA_AUTH_FILE;",
      "const authFileExplicit = true;",
      "const SENSITIVE_FILES = new Set([AUTH_FILE]);",
      'if (argv[i] === "--auth-file") {}',
      'files: multiUser ? path.join(base, "files") : root,',
      "function isPublicIp() {}",
      "function ipv6ToBigInt() {}",
      'if (!ipv6InCidr(value, "2000::", 3)) return false;',
      '["100:0:0:1::", 64];',
      '["3fff::", 20];',
      "function resolvePublicAddresses() {}",
      "function withinDeadline() {}",
      "if (Date.now() >= deadline) {}",
      "deadlineTimer = setTimeout(() => {});",
      "(options.resolveAddresses ?? resolvePublicAddresses)(parsed.hostname);",
      "new URL(location, parsed).href;",
      "truncated = true;",
      "truncated: result.truncated,",
      'reply.header("cache-control", "no-store");',
      'request.log.error({ err: error, requestId: request.id }, "request failed");',
      'throw new Error("拒绝访问 Server 敏感文件");',
      "// #isSensitive guard for sensitive files",
      'throw new Error("鉴权文件必须包含至少一个用户");',
      "class EdgeTtsAdapter {}",
      'export type RemoteAction = "agent.run" | "agent.steer" | "tab.open_run";',
      "export const TOOL_DEFINITIONS = [",
      '  { type: "function", xWebAssist: { risk: "READ", outputTrust: "trusted-status", timeoutMs: 8000 }, function: { name: "server_info" } },',
      '  { type: "function", function: { name: "tts" } },',
      "];",
      ...[
        ["app", "get", "/health"],
        ["app", "get", "/tools"],
        ["api", "post", "/remote-control/tasks"],
        ["api", "get", "/remote-control/tasks/:taskId"],
        ["api", "post", "/remote-control/tasks/:taskId/accept"],
        ["api", "post", "/remote-control/tasks/:taskId/cancel"],
        ["api", "post", "/remote-control/tasks/:taskId/event"],
      ].map(
        ([receiver, method, route]) =>
          `${receiver}.${method}(\`\${apiMount}${route}\`, async () => ({}));`,
      ),
    ].join("\n"),
  );
  await writeFile(uiReferencePath, "fixture-ui\n");
  await mkdir(behaviorTestsDirectory);
  await Promise.all([
    writeFile(
      path.join(behaviorTestsDirectory, "tampermonkey.web-assist.alpha.test.mjs"),
      "alpha behavior\n",
    ),
    writeFile(
      path.join(behaviorTestsDirectory, "tampermonkey.web-assist.beta.test.mjs"),
      "beta behavior\n",
    ),
    writeFile(path.join(behaviorTestsDirectory, "unrelated.test.mjs"), "ignore me\n"),
  ]);
  try {
    await run({
      clientPath,
      serverDir,
      serverFile: path.join(serverDir, "src", "index.ts"),
      uiReferencePath,
      behaviorTestsDirectory,
    });
  } finally {
    await rm(directory, { recursive: true });
  }
}

test("upstream audit extracts the current capability groups without legacy UI helper markers", async () => {
  const module = await loadAuditModule();
  assert.equal(typeof module.auditUpstreamFiles, "function", "audit module must exist");

  await withFixture(async ({ clientPath, serverDir }) => {
    const result = await module.auditUpstreamFiles({ clientPath, serverDir });

    assert.equal(result.client.version, "0.23.0");
    assert.equal(result.client.internalVersion, "0.23.0");
    assert.match(result.client.sha256, /^[0-9a-f]{64}$/u);
    assert.deepEqual(result.client.capabilities, {
      independentMonitoring: true,
      originalImageAnalysis: true,
      boundedOutputRecovery: true,
      activityTaskCenter: true,
      abortableExecution: true,
      attachments: true,
      clipLibrary: true,
      clipReliability: true,
      conversationContentSearch: true,
      composerIsolation: true,
      dynamicCapabilities: true,
      dynamicToolRuntimeDomains: true,
      mouseActivity: true,
      multiKeySearch: true,
      navigationRecovery: true,
      bfcacheLifecycle: true,
      coordinateClick: true,
      coordinateClickStability: true,
      highDefinitionScreenshots: true,
      leaseConflictClassification: true,
      runFinalization: true,
      stoppingFeedback: true,
      verifiedClicks: true,
      persistentNotices: true,
      persistentActionToasts: true,
      perSiteProviderSettings: true,
      responsiveAgentSurfaces: true,
      recoveryDiagnostics: true,
      settingsCloseLibrary: true,
      settingsDensity: true,
      settingsDiscovery: true,
      settingsSaveFailure: true,
      settingsSecretVisibility: true,
      emptyConversationPrompts: true,
      toolRuntime: true,
      untrustedData: true,
    });
    assert.deepEqual(result.client.tools, ["memorize", "page_snapshot", "run_js", "var_save"]);
    assert.deepEqual(result.client.toolContracts, [
      { name: "memorize", properties: [], required: [], enums: {}, schema: {} },
      {
        name: "page_snapshot",
        properties: [],
        required: [],
        enums: {},
        schema: { properties: {}, required: [], type: "object" },
      },
      {
        name: "run_js",
        properties: ["code", "world"],
        required: ["code"],
        enums: { world: ["ISOLATED", "MAIN"] },
        schema: {
          properties: {
            code: { type: "string" },
            world: { enum: ["ISOLATED", "MAIN"], type: "string" },
          },
          required: ["code"],
          type: "object",
        },
      },
      { name: "var_save", properties: [], required: [], enums: {}, schema: {} },
    ]);
    assert.match(result.client.toolContractSha256, /^[0-9a-f]{64}$/u);
    assert.deepEqual(result.client.settingsFields, [
      "apiBase",
      "maxTurns",
      "model",
      "settingsDensity",
      "showAdvancedSettings",
    ]);
    assert.deepEqual(result.warnings, []);
    assert.equal(result.server.version, "0.8.2");
    assert.deepEqual(result.server.remoteActions, ["agent.run", "agent.steer", "tab.open_run"]);
    assert.deepEqual(result.server.capabilities, {
      absoluteFetchDeadline: true,
      authFile: true,
      boundedRedirects: true,
      edgeTts: true,
      failClosedAuthFile: true,
      ipv6GlobalUnicast: true,
      noStoreJson: true,
      perUserFileRoots: true,
      redactedRequestLogging: true,
      remoteToolMetadata: true,
      sensitiveFileProtection: true,
      ssrfProtection: true,
      truncatedFetch: true,
    });
    assert.deepEqual(result.server.tools, ["server_info", "tts"]);
    assert.deepEqual(result.server.routes, [
      "GET /health",
      "GET /remote-control/tasks/:taskId",
      "GET /tools",
      "POST /remote-control/tasks",
      "POST /remote-control/tasks/:taskId/accept",
      "POST /remote-control/tasks/:taskId/cancel",
      "POST /remote-control/tasks/:taskId/event",
    ]);
  });
});

test("upstream audit pins the UI reference and complete Web Assist behavior-test corpus", async () => {
  const module = await loadAuditModule();
  assert.equal(typeof module.auditUpstreamFiles, "function", "audit module must exist");

  await withFixture(async (paths) => {
    const result = await module.auditUpstreamFiles(paths);

    assert.deepEqual(result.uiReference, {
      path: path.resolve(paths.uiReferencePath),
      sha256: "5a8c54cf2943a471d669cd736828dbea23d1e082a5f837238a3063c2d5c7d96f",
    });
    assert.deepEqual(result.behaviorTests, {
      directory: path.resolve(paths.behaviorTestsDirectory),
      count: 2,
      sha256: "74702e6cc493443d307987299533624497deed9ba99960316b946e02e0699c4d",
    });

    await assert.rejects(
      module.auditUpstreamFiles({
        ...paths,
        expected: { behaviorTestsSha256: "0".repeat(64) },
      }),
      /behavior tests SHA-256 drift/u,
    );
  });
});

test("upstream audit rejects hash drift and missing required capabilities", async () => {
  const module = await loadAuditModule();
  assert.equal(typeof module.auditUpstreamFiles, "function", "audit module must exist");

  await withFixture(async ({ clientPath, serverDir }) => {
    await assert.rejects(
      module.auditUpstreamFiles({
        clientPath,
        serverDir,
        expected: { clientSha256: "0".repeat(64) },
      }),
      /client SHA-256 drift/u,
    );
    await writeFile(
      clientPath,
      '// @version 0.22.1\nconst SCRIPT_VERSION = "0.22.1";\nconst DEFAULT_CHAT_SETTINGS = {};\n',
    );
    await assert.rejects(
      module.auditUpstreamFiles({ clientPath, serverDir }),
      /missing capabilities/u,
    );
  });
});

test("upstream audit names missing tools, settings, routes, and remote actions", async () => {
  const module = await loadAuditModule();
  const expected = {
    clientTools: ["memorize", "page_snapshot", "run_js", "var_save"],
    clientSettingsFields: [
      "apiBase",
      "maxTurns",
      "model",
      "settingsDensity",
      "showAdvancedSettings",
    ],
    serverTools: ["server_info", "tts"],
    serverRoutes: [
      "GET /health",
      "GET /remote-control/tasks/:taskId",
      "GET /tools",
      "POST /remote-control/tasks",
      "POST /remote-control/tasks/:taskId/accept",
      "POST /remote-control/tasks/:taskId/cancel",
      "POST /remote-control/tasks/:taskId/event",
    ],
    remoteActions: ["agent.run", "agent.steer", "tab.open_run"],
  };
  const cases = [
    {
      file: "clientPath",
      from: 'name: "page_snapshot"',
      to: 'name: "page_snapshot_removed"',
      error: /client tools drift: missing \[page_snapshot\]/u,
    },
    {
      file: "clientPath",
      from: "maxTurns: 300",
      to: "maxRuns: 300",
      error: /client settings fields drift: missing \[maxTurns\]/u,
    },
    {
      file: "serverFile",
      from: `\${apiMount}/tools`,
      to: `\${apiMount}/tools-removed`,
      error: /server routes drift: missing \[GET \/tools\]/u,
    },
    {
      file: "serverFile",
      from: '"agent.steer"',
      to: '"agent.turn"',
      error: /server remote actions drift: missing \[agent.steer\]/u,
    },
  ];

  for (const drift of cases) {
    await withFixture(async (paths) => {
      const target = paths[drift.file];
      const source = await readFile(target, "utf8");
      await writeFile(target, source.replace(drift.from, drift.to));
      await assert.rejects(module.auditUpstreamFiles({ ...paths, expected }), drift.error);
    });
  }
});

test("upstream audit rejects tool parameter contract drift", async () => {
  const module = await loadAuditModule();
  await withFixture(async ({ clientPath, serverDir }) => {
    const baseline = await module.auditUpstreamFiles({ clientPath, serverDir });
    const source = await readFile(clientPath, "utf8");
    await writeFile(clientPath, source.replace("world:", "realm:"));
    await assert.rejects(
      module.auditUpstreamFiles({
        clientPath,
        serverDir,
        expected: { clientToolContractSha256: baseline.client.toolContractSha256 },
      }),
      /client tool contract SHA-256 drift/u,
    );
  });
});

test("server audit hashes and extracts the same stable source snapshot", async () => {
  const module = await loadAuditModule();
  assert.equal(typeof module.readServerProject, "function", "server reader must be exported");

  await withFixture(async ({ serverDir }) => {
    const indexPath = path.join(serverDir, "src", "index.ts");
    const firstSource = await readFile(indexPath, "utf8");
    const secondSource = `${firstSource}\nconst snapshotMarker = "stable";\n`;
    let sourceReads = 0;
    const readStable = async (target) => {
      if (target === indexPath) {
        sourceReads += 1;
        return sourceReads === 1 ? firstSource : secondSource;
      }
      return readFile(target, "utf8");
    };

    const result = await module.readServerProject(serverDir, { readStable, pause: async () => {} });
    const expectedHash = createHash("sha256")
      .update(`src/index.ts\0${createHash("sha256").update(secondSource).digest("hex")}\n`)
      .digest("hex");
    assert.equal(sourceReads, 3, "one source read per file per complete snapshot");
    assert.equal(result.source, secondSource);
    assert.equal(result.sha256, expectedHash);
  });
});

test("server audit includes files added between complete snapshots", async () => {
  const module = await loadAuditModule();
  await withFixture(async ({ serverDir }) => {
    const indexPath = path.join(serverDir, "src", "index.ts");
    const extraPath = path.join(serverDir, "src", "added.ts");
    let added = false;
    const readStable = async (target) => {
      if (!added && target === indexPath) {
        added = true;
        await writeFile(extraPath, "export const added = true;\n");
      }
      return readFile(target, "utf8");
    };

    const result = await module.readServerProject(serverDir, { readStable, pause: async () => {} });
    assert.equal(result.fileCount, 2);
    assert.match(result.source, /export const added = true;/u);
  });
});

test("upstream audit includes the registry status tool and nested schema constraints", async () => {
  const module = await loadAuditModule();
  await withFixture(async ({ clientPath, serverDir }) => {
    const source = await readFile(clientPath, "utf8");
    await writeFile(
      clientPath,
      `${source}\nconst AGENT_STATUS_DEF = {\n  type: "function",\n  function: {\n    name: "update_agent_status",\n    parameters: {\n      type: "object",\n      properties: {\n        todo: {\n          type: "array",\n          maxItems: 8,\n          items: {\n            type: "object",\n            properties: {\n              status: { type: "string", enum: ["pending", "completed"] },\n            },\n            required: ["status"],\n            additionalProperties: false,\n          },\n        },\n        counters: { type: "object", additionalProperties: { type: "number" } },\n      },\n      additionalProperties: false,\n    },\n  },\n};\n`,
    );

    const result = await module.auditUpstreamFiles({ clientPath, serverDir });
    assert.equal(result.client.tools.includes("update_agent_status"), true);
    const statusContract = result.client.toolContracts.find(
      ({ name }) => name === "update_agent_status",
    );
    assert.deepEqual(statusContract?.schema, {
      additionalProperties: false,
      properties: {
        counters: { additionalProperties: { type: "number" }, type: "object" },
        todo: {
          items: {
            additionalProperties: false,
            properties: { status: { enum: ["completed", "pending"], type: "string" } },
            required: ["status"],
            type: "object",
          },
          maxItems: 8,
          type: "array",
        },
      },
      type: "object",
    });

    const baseline = await module.auditUpstreamFiles({ clientPath, serverDir });
    await writeFile(
      clientPath,
      `${source}\nconst AGENT_STATUS_DEF = {\n  function: { name: "update_agent_status", parameters: { type: "object", properties: { todo: { type: "array", maxItems: 9 } } } },\n};\n`,
    );
    await assert.rejects(
      module.auditUpstreamFiles({
        clientPath,
        serverDir,
        expected: { clientToolContractSha256: baseline.client.toolContractSha256 },
      }),
      /client tool contract SHA-256 drift/u,
    );
  });
});

test("extension product metadata follows the pinned distribution version", async () => {
  const root = path.resolve(import.meta.dirname, "..");
  const [packageSource, versionSource, configSource] = await Promise.all([
    readFile(path.join(root, "apps/extension/package.json"), "utf8"),
    readFile(path.join(root, "apps/extension/src/version.ts"), "utf8"),
    readFile(path.join(root, "apps/extension/wxt.config.ts"), "utf8"),
  ]);
  const packageVersion = JSON.parse(packageSource).version;
  // 版本号的唯一真值源是 package.json + version.ts；upgrade.md 只在私仓存在，
  // 公仓不发布它，所以这里把它降级为「存在时才额外校验」。
  assert.match(
    versionSource,
    new RegExp(`WEB_ASSIST_VERSION\\s*=\\s*"${packageVersion.replaceAll(".", "\\.")}"`, "u"),
  );
  assert.match(configSource, /\bversion:\s*WEB_ASSIST_VERSION/u);

  let upgradeSource;
  try {
    upgradeSource = await readFile(path.join(root, "upgrade.md"), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return; // 公仓：没有 upgrade.md，跳过该层校验
    throw error;
  }
  const documentedRelease = upgradeSource.match(/^## .*?[（(](\d+\.\d+\.\d+)[，,]/mu)?.[1];
  assert.ok(documentedRelease, "upgrade.md must declare the current product release first");
  const parseSemver = (v) => v.split(".").map((n) => Number.parseInt(n, 10));
  const [pkgMajor, pkgMinor, pkgPatch] = parseSemver(packageVersion);
  const [docMajor, docMinor, docPatch] = parseSemver(documentedRelease);
  assert.equal(
    `${pkgMajor}.${pkgMinor}`,
    `${docMajor}.${docMinor}`,
    `upgrade.md release (${documentedRelease}) must match current major.minor (${packageVersion})`,
  );
  assert.ok(
    pkgPatch >= docPatch,
    `package.json version (${packageVersion}) must not lag behind upgrade.md (${documentedRelease})`,
  );
});

test("tool audit follows the live registry and excludes retired declarations", async () => {
  const { toolContractsInDefinitions } = await loadAuditModule();
  const source = `const TOOL_DEFS_BASE = [{function:{name:"page_snapshot",parameters:{type:"object",properties:{}}}}];
    const SAVE_SKILL_DEF = {function:{name:"save_skill",parameters:{type:"object",properties:{}}}};
    const MANAGE_TOOLS_DEF = {function:{name:"manage_tools",parameters:{type:"object",properties:{}}}};
    function rebuildToolRegistry(){const staticDefinitions=[...TOOL_DEFS_BASE,MANAGE_TOOLS_DEF];}`;
  assert.deepEqual(
    toolContractsInDefinitions(source).map((tool) => tool.name),
    ["manage_tools", "page_snapshot"],
  );
});

test("tool audit reads literal Set enums and nested schema references without executing code", async () => {
  const { toolContractsInDefinitions } = await loadAuditModule();
  const source = `const USER_INPUT_TYPES=new Set(["text","boolean","text"]);
  const ASK_USER_DEF={function:{name:"ask_user",parameters:{type:"object",properties:{fields:{type:"array",items:{enum:[...USER_INPUT_TYPES]}}}}}};
  const RENDER_UI_DEF={function:{name:"render_ui",parameters:{type:"object",properties:{fields:{...ASK_USER_DEF.function.parameters.properties.fields,minItems:0}}}}};
  const TOOL_DEFS_BASE=[];function rebuildToolRegistry(){const staticDefinitions=[...TOOL_DEFS_BASE,ASK_USER_DEF,RENDER_UI_DEF];}`;
  const contracts = toolContractsInDefinitions(source);
  assert.equal(contracts.length, 2);
  assert.deepEqual(contracts[0].schema.properties.fields.items.enum, ["boolean", "text"]);
  assert.throws(
    () =>
      toolContractsInDefinitions(
        source.replace('new Set(["text","boolean","text"])', "new Set(getFields())"),
      ),
    /not a static literal/u,
  );
  assert.throws(() => toolContractsInDefinitions(`const Set=()=>{};${source}`), /shadowed Set/u);
  assert.throws(
    () =>
      toolContractsInDefinitions(
        source.replace(
          "ASK_USER_DEF.function.parameters.properties.fields",
          "ASK_USER_DEF.__proto__",
        ),
      ),
    /non-static property/u,
  );
});

test("extracts bounded literal map schemas without running upstream code", async () => {
  const { toolContractsInDefinitions } = await loadAuditModule();
  const source = `const LIMITS={title:160,context:2000}; const RECORD_REFLECTION_DEF={function:{name:"record_reflection",parameters:{type:"object",properties:{...Object.fromEntries(Object.entries(LIMITS).map(([name,maxLength])=>[name,{type:"string",maxLength,description:{title:"Title",context:"Context"}[name]}]))}}}};`;
  const contracts = toolContractsInDefinitions(source, ["RECORD_REFLECTION_DEF"]);
  assert.deepEqual(contracts[0].schema.properties.title, {
    type: "string",
    maxLength: 160,
    description: "Title",
  });
  assert.throws(() =>
    toolContractsInDefinitions(
      source.replace("=>[name,", "=>dangerous([name,").replace("}[name]}]))", "}[name]}])))"),
      ["RECORD_REFLECTION_DEF"],
    ),
  );
  assert.throws(() =>
    toolContractsInDefinitions(`const Object={};${source}`, ["RECORD_REFLECTION_DEF"]),
  );
  assert.throws(
    () =>
      toolContractsInDefinitions(
        source.replace("maxLength,description", "maxLength:RECORD_REFLECTION_DEF,description"),
        ["RECORD_REFLECTION_DEF"],
      ),
    /circular/u,
  );
});
test("upstream audit fails when the baseline requires a UI reference that is absent", async () => {
  const module = await loadAuditModule();

  await withFixture(async (paths) => {
    await assert.rejects(
      module.auditUpstreamFiles({
        ...paths,
        uiReferencePath: undefined,
        expected: { uiReferenceSha256: "0".repeat(64) },
      }),
      /UI reference is required by the baseline but missing from the snapshot/u,
    );
  });
});
