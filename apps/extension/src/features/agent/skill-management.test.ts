import "fake-indexeddb/auto";
import { createId } from "@duoflow/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { skillExecutionPrefix } from "./skill-execution";
import { SkillGuideSchema, skillGuideStorageKey } from "./skill-guides";
import { ToolStateService } from "./state-tools";

const databases: DuoFlowDatabase[] = [];
function setup() {
  const database = new DuoFlowDatabase(`skill-manager-${crypto.randomUUID()}`);
  databases.push(database);
  const state = new ToolStateService(database);
  const context = {
    site: "https://example.test/path",
    source: "user" as const,
    surface: "agent" as const,
    approvalGranted: true,
  };
  const run = (input: Record<string, unknown>) =>
    state.manageSkillGuides(input, context) as Promise<Record<string, unknown>>;
  return { run, database, state, context };
}
afterEach(async () => {
  for (const database of databases.splice(0)) await database.delete();
});
const guide = () => ({
  name: "check_page",
  description: "检查页面",
  steps: [{ action: "verify", instruction: "核对完成标记" }],
  sourceKind: "manual",
});

describe("independent guide management", () => {
  it("records the actual loaded guide version and parameter names without retaining values or claiming execution success", async () => {
    const { run, state, database, context } = setup();
    const created = await run({
      action: "create",
      scope: "global",
      skill: {
        ...guide(),
        parameters: {
          type: "object",
          properties: { term: { type: "string" } },
          required: ["term"],
          additionalProperties: false,
        },
      },
    });
    const published = await run({
      action: "publish",
      scope: "global",
      name: "check_page",
      expectedVersion: created.version,
      expectedRevision: created.revision,
    });
    const conversationId = createId("conversation"),
      taskCycleId = createId("message"),
      callId = createId("tool"),
      runId = createId("run");
    await state.useSkillGuide(
      { name: "check_page", scope: "global", parameters: { term: "private-parameter-value" } },
      context.site,
      { call: { id: callId, runId }, context: { ...context, conversationId, taskCycleId } },
    );
    const records = await database.globalState
      .where("key")
      .startsWith(skillExecutionPrefix(conversationId, taskCycleId))
      .toArray();
    expect(records).toHaveLength(1);
    expect(records[0]?.value).toMatchObject({
      runId,
      callId,
      inputKeys: ["term"],
      version: published.version,
      stage: "guide-loaded",
    });
    expect(JSON.stringify(records)).not.toContain("private-parameter-value");
    expect(records[0]?.value).not.toHaveProperty("status", "success");
  });
  it("creates drafts, gets exact guides, publishes and disables without exposing executable Tools", async () => {
    const { run, state } = setup();
    await state.saveSkill(
      {
        name: "legacy_tool",
        description: "Legacy",
        parameters: {},
        implementation: "async()=>1",
        scope: "global",
        connect_origins: [],
        confirmed: true,
      },
      "https://example.test",
    );
    const created = await run({ action: "create", scope: "global", skill: guide() });
    expect(created).toMatchObject({ type: "guide", status: "draft" });
    const listed = await run({ action: "list" });
    expect(JSON.stringify(listed)).not.toContain("legacy_tool");
    await expect(run({ action: "test", scope: "global", name: "legacy_tool" })).rejects.toThrow(
      "manage_tools",
    );
    const got = await run({ action: "get", scope: "global", name: "check_page" });
    const published = await run({
      action: "publish",
      scope: "global",
      name: got.name,
      expectedVersion: got.version,
      expectedRevision: got.revision,
    });
    expect(published.status).toBe("published");
    expect(
      await state.useSkillGuide(
        { name: "check_page", scope: "global", parameters: {} },
        "https://example.test",
      ),
    ).toContain("核对完成标记");
    const disabled = await run({
      action: "disable",
      scope: "global",
      name: got.name,
      expectedVersion: published.version,
      expectedRevision: published.revision,
    });
    expect(disabled.enabled).toBe(false);
    await expect(
      state.useSkillGuide(
        { name: "check_page", scope: "global", parameters: {} },
        "https://example.test",
      ),
    ).rejects.toThrow("停用");
  });
  it("serializes concurrent writers and detects content edits that retained the same version", async () => {
    const { run, database } = setup();
    const got = await run({ action: "create", scope: "global", skill: guide() });
    const update = {
      action: "update",
      name: got.name,
      scope: "global",
      expectedVersion: got.version,
      expectedRevision: got.revision,
      changes: { description: "updated" },
    };
    const results = await Promise.allSettled([run(update), run(update)]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const fresh = await run({ action: "get", name: got.name, scope: "global" });
    const key = skillGuideStorageKey("global", undefined, "check_page");
    const row = await database.globalState.get(key);
    if (!row) throw new Error("missing guide");
    await database.globalState.put({
      ...row,
      value: { ...SkillGuideSchema.parse(row.value), description: "edited outside manager" },
    });
    await expect(
      run({ ...update, expectedVersion: fresh.version, expectedRevision: fresh.revision }),
    ).rejects.toThrow("版本");
  });
  it("guide delete retains same-name historical Tools, and rename uses guide CAS", async () => {
    const { run, database } = setup();
    const created = await run({ action: "create", scope: "global", skill: guide() });
    const tool = {
      id: "global:check_page",
      name: "check_page",
      description: "Tool",
      parameters: {},
      implementation: "async()=>1",
      runtime: "page" as const,
      connectOrigins: [],
      enabled: true,
      version: 1,
      scope: "global" as const,
      createdAt: 1,
      updatedAt: 1,
    };
    await database.skills.put(tool);
    await run({
      action: "delete",
      scope: "global",
      name: created.name,
      expectedVersion: created.version,
      expectedRevision: created.revision,
    });
    expect(await database.skills.get(tool.id)).toEqual(tool);
    await database.skills.delete(tool.id);
    const fresh = await run({ action: "create", scope: "global", skill: guide() });
    const renamed = await run({
      action: "update",
      scope: "global",
      name: fresh.name,
      expectedVersion: fresh.version,
      expectedRevision: fresh.revision,
      changes: { name: "renamed_guide" },
    });
    expect(renamed.name).toBe("renamed_guide");
    await expect(run({ action: "get", scope: "global", name: "check_page" })).rejects.toThrow(
      "不存在",
    );
    expect(await run({ action: "get", scope: "global", name: "renamed_guide" })).toMatchObject({
      name: "renamed_guide",
    });
  });
  it("checks the real lease repository outside the narrower guide transaction", async () => {
    const { state, context, database } = setup();
    const result = await state.manageSkillGuides(
      { action: "create", scope: "global", skill: guide() },
      {
        ...context,
        verifyLease: async () => {
          await database.conversationLeases.toArray();
          return true;
        },
      },
    );
    expect(result).toMatchObject({ ok: true });
  });
  it("rejects JS guides and rolls back writes if the lease expires before commit", async () => {
    const { state, context, run } = setup();
    await expect(
      run({
        action: "create",
        scope: "global",
        skill: { ...guide(), implementation: "async()=>1" },
      }),
    ).rejects.toThrow("manage_tools");
    let checks = 0;
    await expect(
      state.manageSkillGuides(
        { action: "create", scope: "global", skill: guide() },
        { ...context, verifyLease: async () => ++checks < 3 },
      ),
    ).rejects.toThrow("租约");
    expect((await run({ action: "list" })).count).toBe(0);
  });
});

describe("settings guide collection", () => {
  it("replaces only the selected guide scope and rejects stale JSON editors", async () => {
    const { state, run, database } = setup();
    await run({ action: "create", scope: "site", skill: { ...guide(), name: "site_guide" } });
    await state.saveSkill(
      {
        name: "old_tool",
        description: "Tool",
        parameters: {},
        implementation: "async()=>1",
        scope: "global",
        connect_origins: [],
        confirmed: true,
      },
      "https://example.test",
    );
    const initial = await state.skillGuideCollection("global");
    const saved = await state.replaceSkillGuideCollection({
      scope: "global",
      raw: JSON.stringify([{ ...guide(), type: "guide", status: "published" }]),
      expectedRevision: initial.revision,
    });
    expect(JSON.parse(saved.raw)[0]).toMatchObject({ type: "guide", status: "draft", version: 1 });
    expect(await database.skills.get("global:old_tool")).toBeDefined();
    expect((await state.skillGuideCollection("site", "example.test")).raw).toContain("site_guide");
    await expect(
      state.replaceSkillGuideCollection({
        scope: "global",
        raw: "[]",
        expectedRevision: initial.revision,
      }),
    ).rejects.toThrow("其他页面");
    await expect(
      state.replaceSkillGuideCollection({
        scope: "global",
        raw: JSON.stringify([{ ...guide(), implementation: "async()=>1" }]),
        expectedRevision: saved.revision,
      }),
    ).rejects.toThrow("Tools");
    expect(await state.skillGuideCollection("global")).toEqual(saved);
  });
  it("preserves malformed stored guides, includes them in CAS and rejects wrong enabled types", async () => {
    const { state, database } = setup();
    const key = skillGuideStorageKey("global", undefined, "check_page");
    const broken = {
      key,
      value: { name: "check_page", scope: "global", legacyEvidence: "retained" },
      updatedAt: 1,
    };
    await database.globalState.put(broken);
    const loaded = await state.skillGuideCollection("global");
    expect(loaded.raw).toBe("");
    await expect(
      state.replaceSkillGuideCollection({
        scope: "global",
        raw: JSON.stringify([guide()]),
        expectedRevision: loaded.revision,
      }),
    ).rejects.toThrow("旧指南");
    expect(await database.globalState.get(key)).toEqual(broken);
    await database.globalState.put({
      ...broken,
      updatedAt: 2,
      value: { ...broken.value, legacyEvidence: "changed" },
    });
    await expect(
      state.replaceSkillGuideCollection({
        scope: "global",
        raw: "[]",
        expectedRevision: loaded.revision,
      }),
    ).rejects.toThrow("其他页面");
    await database.globalState.delete(key);
    const initial = await state.skillGuideCollection("global");
    for (const enabled of ["false", null, 0])
      await expect(
        state.replaceSkillGuideCollection({
          scope: "global",
          raw: JSON.stringify([{ ...guide(), enabled }]),
          expectedRevision: initial.revision,
        }),
      ).rejects.toThrow("boolean");
  });
  it("keeps an unchanged published guide version and returns edited guides to draft", async () => {
    const { state, run } = setup();
    const created = await run({ action: "create", scope: "global", skill: guide() });
    const published = await run({
      action: "publish",
      scope: "global",
      name: created.name,
      expectedVersion: created.version,
      expectedRevision: created.revision,
    });
    const current = await state.skillGuideCollection("global");
    const same = await state.replaceSkillGuideCollection({
      scope: "global",
      raw: current.raw,
      expectedRevision: current.revision,
    });
    expect(JSON.parse(same.raw)[0]).toMatchObject({
      status: "published",
      version: published.version,
    });
    const next = JSON.parse(same.raw);
    next[0].description = "changed";
    const edited = await state.replaceSkillGuideCollection({
      scope: "global",
      raw: JSON.stringify(next),
      expectedRevision: same.revision,
    });
    expect(JSON.parse(edited.raw)[0]).toMatchObject({
      status: "draft",
      version: Number(published.version) + 1,
    });
  });
  it("implements metadata and guide definition/source views without pretending guides have executable JS", async () => {
    const { run } = setup();
    await run({ action: "create", scope: "global", skill: guide() });
    const metadata = await run({
      action: "get",
      scope: "global",
      name: "check_page",
      view: "metadata",
    });
    expect(metadata).toMatchObject({ stepCount: 1, type: "guide" });
    expect(metadata.skill).toBeUndefined();
    const definition = await run({
      action: "get",
      scope: "global",
      name: "check_page",
      view: "definition",
    });
    expect(definition.skill).toMatchObject({ steps: [{ instruction: "核对完成标记" }] });
    expect(
      await run({
        action: "get",
        scope: "global",
        name: "check_page",
        view: "source",
        sourceEditToken: "unused-tool-token",
        schemaEditToken: "unused-schema-token",
        descriptionEditToken: "unused-description-token",
      }),
    ).toEqual(definition);
  });

  it("supports kebab-case Markdown SKILL.md guides and lists site-scoped skill hosts", async () => {
    const { state, context } = setup();

    const created = (await state.manageSkillGuides(
      {
        action: "create",
        scope: "global",
        skill: {
          name: "scrapecreators-social-research",
          title: "ScrapeCreators 社媒研究工作流",
          description: "基于 ScrapeCreators API 的社媒研究流程指南",
          content: "# ScrapeCreators 社媒研究\n\n## 第 1 步\n明确平台与窗口。",
          version: "1.0.0",
        },
      },
      { ...context, site: "https://github.com/ScrapeCreators/social-media-research-skills" },
    )) as { ok: boolean; name: string; status: string };
    expect(created).toMatchObject({
      ok: true,
      name: "scrapecreators-social-research",
      status: "draft",
    });

    const fetched = (await state.manageSkillGuides(
      { action: "get", scope: "global", name: "scrapecreators-social-research" },
      { ...context, site: "https://github.com/ScrapeCreators/social-media-research-skills" },
    )) as { skill: { content?: string; steps: unknown[] } };
    expect(fetched.skill.content).toContain("ScrapeCreators 社媒研究");
    expect(fetched.skill.steps).toEqual([]);

    await state.manageSkillGuides(
      {
        action: "create",
        scope: "site",
        skill: {
          name: "x-research-flow",
          description: "X.com 调研流程",
          content: "# X 调研\n按话题检索。",
        },
      },
      { ...context, site: "https://x.com/home" },
    );
    await expect(state.listSkillGuideSites()).resolves.toEqual(["x.com"]);
  });

  it("publishes hyphenated site skills, runs them via run_skill_guide, and accepts scroll/drag steps", async () => {
    const { state, context } = setup();
    const siteUrl = "https://ai-pose-gallery.anhao.app/studio";

    const created = (await state.manageSkillGuides(
      {
        action: "create",
        scope: "site",
        site: "ai-pose-gallery.anhao.app",
        skill: {
          name: "ai-pose-character-composite",
          description: "三图库挑选参考图并合成角色图",
          steps: [
            {
              action: "scroll",
              instruction: "向下滚动浏览图库",
              target: { region: "图库列表" },
            },
            {
              action: "click",
              instruction: "点击加入配方",
              target: { role: "button", name: "加入配方", anchor: "SPR-0002 春季穿搭" },
            },
            {
              action: "drag",
              instruction: "拖拽调整图层顺序",
              target: { role: "region", name: "合成台" },
            },
          ],
          successCriteria: ["角色配方槽已满 3/3"],
        },
      },
      { ...context, site: siteUrl },
    )) as { ok: boolean; status: string; stepCount: number };

    expect(created).toMatchObject({ ok: true, status: "draft", stepCount: 3 });

    // Draft skills are rejected by default, but can be trial-run with allowDraft: true without publishing.
    await expect(
      state.useSkillGuide(
        { name: "ai-pose-character-composite", scope: "site", parameters: {} },
        siteUrl,
      ),
    ).rejects.toThrow("草稿指南尚未发布");

    const draftTrial = await state.useSkillGuide(
      { name: "ai-pose-character-composite", scope: "site", parameters: {}, allowDraft: true },
      siteUrl,
    );
    expect(draftTrial).toContain("草稿试跑模式");
    expect(draftTrial).toContain("ai-pose-character-composite");

    const published = await state.publishSkillGuide({
      name: "ai-pose-character-composite",
      scope: "site",
      site: "ai-pose-gallery.anhao.app",
    });
    expect(published).toMatchObject({
      published: true,
      name: "ai-pose-character-composite",
      scope: "site",
      site: "ai-pose-gallery.anhao.app",
    });

    const fetched = (await state.manageSkillGuides(
      {
        action: "get",
        scope: "site",
        site: "ai-pose-gallery.anhao.app",
        name: "ai-pose-character-composite",
      },
      { ...context, site: siteUrl },
    )) as {
      status: string;
      skill: { steps: Array<{ action: string; target?: { anchor?: string } }> };
    };
    expect(fetched.status).toBe("published");
    expect(fetched.skill.steps.map((s) => s.action)).toEqual(["scroll", "click", "drag"]);
    expect(fetched.skill.steps[1]?.target?.anchor).toBe("SPR-0002 春季穿搭");

    const rendered = await state.useSkillGuide(
      { name: "ai-pose-character-composite", scope: "site", parameters: {} },
      siteUrl,
    );
    expect(rendered).toContain("ai-pose-character-composite");

    await expect(
      state.manageSkillGuides(
        {
          action: "create",
          scope: "site",
          site: "ai-pose-gallery.anhao.app",
          skill: {
            name: "bad-step-skill",
            description: "无效动作测试",
            steps: [{ action: "teleport", instruction: "无效动作" }],
          },
        },
        { ...context, site: siteUrl },
      ),
    ).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
      message: expect.stringContaining("不支持的技能步骤 action: teleport"),
    });
  });
});
