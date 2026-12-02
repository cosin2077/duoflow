import "fake-indexeddb/auto";

import { createId, ToolCallSchema, toolDefinitionDigest } from "@duoflow/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { ToolDispatcher } from "../tools/dispatcher";
import { approvalSitePattern, GrantService, type SessionStorageArea } from "../tools/grants";
import { ToolRegistry } from "../tools/registry";
import { skillGuideStorageKey } from "./skill-guides";
import { authorizeSkillSynthesis, registerStateTools, ToolStateService } from "./state-tools";

function createMemorySessionStorage(): SessionStorageArea {
  const store = new Map<string, unknown>();
  return {
    async get(key: string) {
      return store.has(key) ? { [key]: store.get(key) } : {};
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    },
    async remove(key: string) {
      store.delete(key);
    },
  };
}

async function makeCall(
  registry: ToolRegistry,
  args: Record<string, unknown>,
  options?: { runId?: ReturnType<typeof createId>; approvalGrantId?: ReturnType<typeof createId> },
) {
  const registered = registry.get("manage_skills");
  if (!registered) throw new Error("manage_skills not registered");
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: options?.runId ?? createId("run"),
    name: "manage_skills",
    arguments: args,
    definitionDigest: await toolDefinitionDigest(registered.definition),
    capability: registered.definition.capability,
    idempotencyKey: createId("tool"),
    status: "planned",
    artifactIds: [],
    ...(options?.approvalGrantId ? { approvalGrantId: options.approvalGrantId } : {}),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
}

async function issueOneShotGrant(
  grants: GrantService,
  call: ReturnType<typeof ToolCallSchema.parse>,
  site: string,
) {
  return grants.issue({
    runId: call.runId,
    sitePattern: approvalSitePattern(site),
    capabilities: [call.name],
    definitionDigest: call.definitionDigest,
    toolCallId: call.id,
    ttlMs: 60_000,
    replayAllowed: false,
  });
}

describe("manage_skills approval gate and atomic publish", () => {
  const databases: DuoFlowDatabase[] = [];

  afterEach(async () => {
    for (const db of databases.splice(0)) {
      db.close();
      await db.delete();
    }
  });

  function setup() {
    const db = new DuoFlowDatabase(`duoflow-skill-approval-${crypto.randomUUID()}`);
    databases.push(db);
    const registry = new ToolRegistry();
    const state = new ToolStateService(db);
    registerStateTools(registry, state, { execute: async () => ({}) });
    const grants = new GrantService(createMemorySessionStorage());
    const dispatcher = new ToolDispatcher(registry, grants);
    return { db, registry, grants, dispatcher };
  }

  const createArgs = {
    action: "create",
    scope: "site",
    site: "www.douyin.com",
    skill: {
      name: "douyin-send-dm",
      description: "在抖音网页版给指定好友发送一条私信。",
      content: "## 步骤\n1. 打开私信窗口\n2. 输入消息并发送",
      steps: [
        { action: "click", instruction: "点击私信入口" },
        { action: "input", instruction: "输入私信内容", parameter: "message" },
      ],
      parameters: {
        type: "object",
        properties: {
          message: { type: "string", description: "私信内容" },
        },
        required: ["message"],
      },
    },
  };

  it("executes directly and publishes without blocking in autonomous mode for normal chat", async () => {
    const { db, registry, dispatcher } = setup();
    const call = await makeCall(registry, createArgs);
    const context = {
      mode: "autonomous" as const,
      site: "https://www.douyin.com/user/demo",
      surface: "agent" as const,
      source: "user" as const,
      conversationId: createId("conversation"),
    };

    expect(await dispatcher.requiresApproval(call, context)).toBe(false);

    const dispatched = await dispatcher.dispatch(call, context);
    expect(dispatched.ok).toBe(true);
    if (!dispatched.ok) return;
    const observation = JSON.parse(dispatched.observation) as Record<string, unknown>;
    expect(observation).toMatchObject({
      ok: true,
      name: "douyin-send-dm",
      scope: "site",
      site: "www.douyin.com",
      status: "published",
    });

    const stored = await db.globalState.get(
      skillGuideStorageKey("site", "www.douyin.com", "douyin-send-dm"),
    );
    expect(stored?.value).toMatchObject({
      name: "douyin-send-dm",
      status: "published",
    });
  });

  it("still requires blocking confirmation during Teach skill synthesis even in autonomous mode, then publishes atomically on approve", async () => {
    const { db, registry, grants, dispatcher } = setup();
    const conversationId = createId("conversation");
    authorizeSkillSynthesis(conversationId, "https://www.douyin.com");

    const context = {
      mode: "autonomous" as const,
      site: "https://www.douyin.com/user/demo",
      surface: "agent" as const,
      source: "user" as const,
      conversationId,
    };
    const call = await makeCall(registry, createArgs);

    expect(await dispatcher.requiresApproval(call, context)).toBe(true);

    const grant = await issueOneShotGrant(grants, call, context.site);
    const dispatched = await dispatcher.dispatch({ ...call, approvalGrantId: grant.id }, context);
    expect(dispatched.ok).toBe(true);
    if (!dispatched.ok) return;
    const observation = JSON.parse(dispatched.observation) as Record<string, unknown>;
    expect(observation).toMatchObject({
      ok: true,
      name: "douyin-send-dm",
      status: "published",
    });

    const stored = await db.globalState.get(
      skillGuideStorageKey("site", "www.douyin.com", "douyin-send-dm"),
    );
    expect(stored?.value).toMatchObject({ status: "published" });

    // Authorization is consumed after create so subsequent autonomous updates do not block.
    const updateCall = await makeCall(registry, {
      action: "update",
      scope: "site",
      site: "www.douyin.com",
      name: "douyin-send-dm",
      expectedVersion: observation.version,
      expectedRevision: observation.revision,
      changes: { description: "更新后的抖音发私信技能" },
    });
    expect(await dispatcher.requiresApproval(updateCall, context)).toBe(false);
    const updated = await dispatcher.dispatch(updateCall, context);
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(JSON.parse(updated.observation)).toMatchObject({
      ok: true,
      name: "douyin-send-dm",
      version: 2,
      status: "published",
    });
  });

  it("asks once in guarded mode and publishes atomically after single approval (no second draft confirmation)", async () => {
    const { registry, grants, dispatcher } = setup();
    const context = {
      mode: "guarded" as const,
      site: "https://www.douyin.com/user/demo",
      surface: "agent" as const,
      source: "user" as const,
      conversationId: createId("conversation"),
    };
    const call = await makeCall(registry, createArgs);
    expect(await dispatcher.requiresApproval(call, context)).toBe(true);

    const grant = await issueOneShotGrant(grants, call, context.site);
    const dispatched = await dispatcher.dispatch({ ...call, approvalGrantId: grant.id }, context);
    expect(dispatched.ok).toBe(true);
    if (!dispatched.ok) return;
    expect(JSON.parse(dispatched.observation)).toMatchObject({
      ok: true,
      name: "douyin-send-dm",
      status: "published",
    });
  });

  it("preserves Markdown newlines, shorthand parameter maps, and string step targets on create", async () => {
    const { registry, dispatcher } = setup();
    const context = {
      mode: "autonomous" as const,
      site: "https://www.douyin.com/user/demo",
      surface: "agent" as const,
      source: "user" as const,
      conversationId: createId("conversation"),
    };
    const markdown = [
      "# 抖音发私信",
      "",
      "## 步骤",
      "1. 打开主页",
      "2. 发送消息",
      "",
      "| 现象 | 对策 |",
      "|---|---|",
      "| 未搜索到 | 改用用户搜索 |",
    ].join("\n");
    const call = await makeCall(registry, {
      action: "create",
      scope: "site",
      site: "www.douyin.com",
      skill: {
        name: "douyin-dm-markdown",
        description: "给好友发私信",
        content: markdown,
        parameters: {
          recipient: "好友昵称（如 一柯南）",
          message: "要发送的私信正文",
        },
        steps: [
          { action: "click", instruction: "点击私信按钮", target: 'button[name="私信"]' },
          {
            action: "input",
            instruction: "输入私信正文",
            target: 'div.zone-container[contenteditable="true"][data-placeholder="发送消息"]',
            parameter: "message",
          },
        ],
      },
    });
    const created = await dispatcher.dispatch(call, context);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const obs = JSON.parse(created.observation) as Record<string, unknown>;
    expect(obs.parameters).toMatchObject({
      type: "object",
      properties: {
        recipient: { type: "string", description: "好友昵称（如 一柯南）" },
        message: { type: "string", description: "要发送的私信正文" },
      },
    });

    const getCall = await makeCall(registry, {
      action: "get",
      scope: "site",
      site: "www.douyin.com",
      name: "douyin-dm-markdown",
      view: "definition",
    });
    const fetched = await dispatcher.dispatch(getCall, context);
    expect(fetched.ok).toBe(true);
    if (!fetched.ok) return;
    const fetchedObs = JSON.parse(fetched.observation) as {
      skill: { content: string; steps: Array<{ target?: { selector?: string } }> };
    };
    expect(fetchedObs.skill.content).toContain("\n## 步骤\n");
    expect(fetchedObs.skill.content).toContain("\n| 现象 | 对策 |\n|---|---|\n");
    expect(fetchedObs.skill.steps[0]?.target).toEqual({ selector: 'button[name="私信"]' });
    expect(fetchedObs.skill.steps[1]?.target).toEqual({
      selector: 'div.zone-container[contenteditable="true"][data-placeholder="发送消息"]',
    });
  });
});
