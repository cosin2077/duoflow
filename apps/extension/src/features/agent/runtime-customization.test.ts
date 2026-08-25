import {
  createId,
  MemoryEntrySchema,
  SettingsSnapshotSchema,
  StoredSkillSchema,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { buildAgentRuntimeCustomization, executeCustomTool } from "./runtime-customization";

describe("Agent runtime customization", () => {
  it("injects global and site prompts and memory while exposing scoped custom tools", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      enhancedControl: { enabled: true, acknowledgedAt: 1 },
      capabilities: {
        domToolsEnabled: true,
        runJsEnabled: true,
        showUsageStats: true,
        pageRuntimePluginsEnabled: false,
      },
      extensions: {
        systemPrompt: "全局要求：先列证据。",
        sitePrompts: { "docs.example.test": "本站要求：引用标题。", "other.test": "不得注入" },
        globalToolsRaw: JSON.stringify([
          {
            name: "collect_headings",
            description: "收集标题",
            parameters: { type: "object", properties: {}, additionalProperties: false },
            implementation:
              "async () => [...document.querySelectorAll('h1,h2')].map((el) => el.textContent)",
          },
          {
            name: "page_snapshot",
            description: "不得覆盖内置工具",
            parameters: { type: "object", properties: {}, additionalProperties: false },
            implementation: "async () => 'shadowed'",
          },
        ]),
        siteToolsRaw: {
          "docs.example.test": JSON.stringify([
            {
              name: "read_doc_meta",
              description: "读取文档元数据",
              parameters: { type: "object", properties: {}, additionalProperties: false },
              implementation: "async () => ({ title: document.title })",
            },
          ]),
        },
        globalMemory: "用户偏好中文。",
        siteMemory: { "docs.example.test": "文档站点先查看目录。", "other.test": "不得注入" },
      },
    });

    const runtime = buildAgentRuntimeCustomization(
      settings,
      "https://docs.example.test/guide",
      new Set(["page_snapshot"]),
    );

    expect(runtime.systemPrompt).toContain("通用浏览器 Agent");
    expect(runtime.systemPrompt).toContain("全局要求：先列证据。");
    expect(runtime.systemPrompt).toContain("本站要求：引用标题。");
    expect(runtime.systemPrompt).toContain("<MEMORY>");
    expect(runtime.systemPrompt).toContain("用户偏好中文。");
    expect(runtime.systemPrompt).toContain("文档站点先查看目录。");
    expect(runtime.systemPrompt).not.toContain("不得注入");
    expect(runtime.tools.map(({ definition }) => definition.name)).toEqual([
      "collect_headings",
      "read_doc_meta",
    ]);
  });

  it("injects Agent-created memory and exposes persisted executable skills for the current site", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      enhancedControl: { enabled: true, acknowledgedAt: 1 },
      capabilities: {
        domToolsEnabled: true,
        runJsEnabled: true,
        showUsageStats: false,
        pageRuntimePluginsEnabled: false,
      },
    });
    const runtime = buildAgentRuntimeCustomization(
      settings,
      "https://docs.example.test/guide",
      new Set(["page_snapshot"]),
      {
        memories: [
          MemoryEntrySchema.parse({
            id: createId("memory"),
            scope: "global",
            content: "Agent 记录：回答时给出来源。",
            provenance: "user request",
            createdAt: 1,
            updatedAt: 1,
          }),
          MemoryEntrySchema.parse({
            id: createId("memory"),
            scope: "site",
            site: "docs.example.test",
            content: "本站先读取目录。",
            provenance: "successful workflow",
            createdAt: 2,
            updatedAt: 2,
          }),
        ],
        skills: [
          StoredSkillSchema.parse({
            id: "global:collect_titles",
            name: "collect_titles",
            description: "收集页面标题",
            parameters: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
            implementation:
              "async () => [...document.querySelectorAll('h1,h2')].map((el) => el.textContent)",
            scope: "global",
            createdAt: 3,
            updatedAt: 3,
          }),
          StoredSkillSchema.parse({
            id: "site:docs.example.test:read_outline",
            name: "read_outline",
            description: "读取本站目录",
            parameters: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
            implementation: "async () => document.querySelector('nav')?.textContent",
            scope: "site",
            site: "docs.example.test",
            createdAt: 4,
            updatedAt: 4,
          }),
          StoredSkillSchema.parse({
            id: "site:other.test:hidden_skill",
            name: "hidden_skill",
            description: "其他站点工具",
            parameters: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
            implementation: "async () => true",
            scope: "site",
            site: "other.test",
            createdAt: 5,
            updatedAt: 5,
          }),
        ],
      },
    );

    expect(runtime.systemPrompt).toContain("Agent 记录：回答时给出来源。");
    expect(runtime.systemPrompt).toContain("本站先读取目录。");
    expect(runtime.tools.map(({ definition }) => definition.name)).toEqual([
      "collect_titles",
      "read_outline",
    ]);
  });

  it("does not expose custom code tools while enhanced execution is disabled", () => {
    const runtime = buildAgentRuntimeCustomization(
      SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        enhancedControl: { enabled: false },
        extensions: {
          globalToolsRaw: JSON.stringify([
            {
              name: "hidden_tool",
              description: "不应暴露",
              parameters: { type: "object", properties: {}, additionalProperties: false },
              implementation: "async () => true",
            },
          ]),
        },
      }),
      "https://example.test/page",
      new Set(),
    );

    expect(runtime.tools).toEqual([]);
  });

  it("executes custom code only through approved MAIN-world user scripts", async () => {
    const execute = vi.fn(async () => ({ observation: '{"count":2}' }));
    const runtime = buildAgentRuntimeCustomization(
      SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        enhancedControl: { enabled: true, acknowledgedAt: 1 },
        capabilities: {
          domToolsEnabled: true,
          runJsEnabled: true,
          showUsageStats: true,
          pageRuntimePluginsEnabled: false,
        },
        extensions: {
          globalToolsRaw: JSON.stringify([
            {
              name: "count_links",
              description: "统计链接",
              parameters: {
                type: "object",
                properties: { visibleOnly: { type: "boolean" } },
                additionalProperties: false,
              },
              implementation:
                "async (args) => ({ count: document.links.length, visibleOnly: args.visibleOnly })",
            },
          ]),
        },
      }),
      "https://example.test/page",
      new Set(),
    );
    const custom = runtime.tools[0];
    if (!custom) throw new Error("custom tool fixture missing");

    await expect(
      executeCustomTool(
        { execute },
        custom,
        { visibleOnly: true },
        {
          runId: "run_00000000-0000-4000-8000-000000000000",
          site: "https://example.test/page",
          target: { tabId: 3, frameId: 0 },
          approvalGranted: true,
        },
      ),
    ).resolves.toEqual({ observation: '{"count":2}' });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ world: "MAIN", code: expect.stringContaining("visibleOnly") }),
      expect.objectContaining({ approvalGranted: true, target: { tabId: 3, frameId: 0 } }),
    );
  });
});
