import "fake-indexeddb/auto";

import { createId, ToolCallSchema, toolDefinitionDigest } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { ToolRegistry } from "../tools/registry";
import { FileSystemService } from "./file-system";
import { registerFileSystemTool } from "./file-system-tools";
import { verifyResearchArtifacts } from "./research-verification";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

async function fixture() {
  const database = new WebAssistDatabase(`research-verification-${crypto.randomUUID()}`);
  databases.push(database);
  const service = new FileSystemService(database);
  const workspaceId = "origin:https://research.example:conversation:conversation_fixture";
  const taskCycleId = createId("message");
  const root = `research/${taskCycleId}`;
  const write = async (path: string, content: string) =>
    service.execute(
      { action: "write", path: `${root}/${path}`, content, mode: "create" },
      { workspaceId },
    );
  await write("state.json", JSON.stringify({ taskCycleId, question: "事实是否成立？" }));
  await write("source.md", "官方文档说明，此功能从 2026 年开始提供。更多正文用于检查定位。");
  const body = (await service.execute(
    { action: "stat", path: `${root}/source.md` },
    { workspaceId },
  )) as { file: { fileRef: string } };
  await write(
    "sources.jsonl",
    `${JSON.stringify({
      sourceId: "official-doc",
      url: "https://docs.example.test/feature",
      capture: { complete: true },
      fileRef: body.file.fileRef,
    })}\n`,
  );
  await write(
    "claims.jsonl",
    `${JSON.stringify({
      claimId: "claim-1",
      sourceId: "official-doc",
      quote: "此功能从 2026 年开始提供",
    })}\n`,
  );
  await write("report.md", "结论见 [source:official-doc]。\n");
  return { service, workspaceId, taskCycleId, root };
}

describe("verifyResearchArtifacts", () => {
  it("checks task-local files, complete source capture, exact quotes, and report citations", async () => {
    const context = await fixture();
    await expect(verifyResearchArtifacts(context.service, context)).resolves.toMatchObject({
      ok: true,
      verification: "verified",
      structuralOnly: true,
      sources: 1,
      claims: 1,
    });
  });

  it("reports a missing quote and citation as inconclusive", async () => {
    const context = await fixture();
    const read = (await context.service.execute(
      { action: "read", path: `${context.root}/claims.jsonl` },
      { workspaceId: context.workspaceId },
    )) as { file: { revision: string } };
    await context.service.execute(
      {
        action: "write",
        path: `${context.root}/claims.jsonl`,
        content: `${JSON.stringify({
          claimId: "claim-1",
          sourceId: "official-doc",
          quote: "invented quote",
        })}\n`,
        mode: "replace",
        expectedRevision: read.file.revision,
      },
      { workspaceId: context.workspaceId },
    );
    const report = (await context.service.execute(
      { action: "read", path: `${context.root}/report.md` },
      { workspaceId: context.workspaceId },
    )) as { file: { revision: string } };
    await context.service.execute(
      {
        action: "write",
        path: `${context.root}/report.md`,
        content: "结论没有引用来源。\n",
        mode: "replace",
        expectedRevision: report.file.revision,
      },
      { workspaceId: context.workspaceId },
    );

    await expect(verifyResearchArtifacts(context.service, context)).resolves.toMatchObject({
      ok: false,
      verification: "inconclusive",
      issues: expect.arrayContaining([
        "主张 claim-1 的引文未能在来源定位",
        "报告缺少 [source:official-doc] 引用",
      ]),
    });
  });

  it("rejects path-like or malformed task identities without reading another workspace path", async () => {
    const context = await fixture();
    await expect(
      verifyResearchArtifacts(context.service, { ...context, taskCycleId: "../other" }),
    ).resolves.toMatchObject({
      ok: false,
      verification: "inconclusive",
      error: "当前研究任务没有有效的任务周期标识",
    });
  });

  it("rejects aborted verification", async () => {
    const context = await fixture();
    const controller = new AbortController();
    controller.abort(new DOMException("Aborted", "AbortError"));
    await expect(
      verifyResearchArtifacts(context.service, { ...context, signal: controller.signal }),
    ).rejects.toThrow("Aborted");
  });

  it("exposes verification only to the current deep research main Agent", async () => {
    const context = await fixture();
    const registry = registerFileSystemTool(new ToolRegistry(), context.service);
    const registered = registry.get("file_system");
    if (!registered) throw new Error("FileSystem tool is not registered");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "file_system",
      arguments: { action: "verify_research" },
      capability: registered.definition.capability,
      definitionDigest: await toolDefinitionDigest(registered.definition),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    const execute = (contextInput: {
      researchMode?: boolean;
      surface?: "agent" | "subagent";
      taskCycleId?: string;
    }) =>
      registered.execute(call, {
        site: "https://research.example",
        conversationId: "conversation_fixture",
        ...contextInput,
      });

    await expect(
      execute({ researchMode: true, surface: "subagent", taskCycleId: context.taskCycleId }),
    ).resolves.toMatchObject({
      observation: expect.stringContaining('"code":"research_scope_denied"'),
    });
    await expect(
      execute({ surface: "agent", taskCycleId: context.taskCycleId }),
    ).resolves.toMatchObject({
      observation: expect.stringContaining('"code":"research_scope_denied"'),
    });
    await expect(
      execute({ researchMode: true, surface: "agent", taskCycleId: context.taskCycleId }),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"verification":"verified"') });
  });
});
