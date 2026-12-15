import { afterEach, describe, expect, it } from "vitest";
import { ContentPageExecutor } from "../../content/executor";
import { compactRecordingEpisode, compileEpisodeToSkillSteps } from "../skill-recording/compactor";
import type { SkillRecordingSession } from "../skill-recording/types";
import {
  executeDeterministicSkillGuide,
  hasCompiledDeterministicPlan,
  resolveNodeForSkillStep,
} from "./skill-deterministic-runner";
import type { SkillGuide } from "./skill-guides";

const TEST_TARGET = {
  tabId: 1,
  frameId: 0,
  documentId: "skill-det-doc",
  url: "https://shop.example/search",
};

function makeGuide(steps: SkillGuide["steps"]): SkillGuide {
  return {
    schemaVersion: 1,
    name: "filter_catalog",
    description: "Filter catalog items deterministically",
    scope: "site",
    site: "shop.example",
    status: "published",
    version: 1,
    enabled: true,
    parameters: {
      type: "object",
      properties: {
        keyword: { type: "string" },
        category: { type: "string" },
      },
      additionalProperties: false,
    },
    preconditions: [],
    successCriteria: [],
    steps,
    sourceKind: "demo",
    validation: { status: "valid", level: "structure_only", errors: [], warnings: [] },
    createdAt: 1,
    updatedAt: 1,
  };
}

describe("Skill deterministic compilation & self-heal runner", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("compiles recording episodes with locatorCandidates, postCondition, and commit riskHint", () => {
    const session: SkillRecordingSession = {
      schemaVersion: 4,
      id: "rec-1",
      conversationId: "conv-1",
      goal: "Filter and submit report",
      origin: "https://shop.example",
      pageUrl: "https://shop.example/search",
      trackedTabIds: [1],
      status: "stopped",
      startedAt: 1000,
      updatedAt: 5000,
      stoppedAt: 5000,
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
      steps: [
        {
          id: "s1",
          at: 1200,
          action: "input",
          instruction: "输入关键词",
          url: "https://shop.example/search",
          parameter: "keyword",
          isParameter: true,
          sampleValue: "Rust",
          target: { role: "textbox", name: "Keyword", placeholder: "Search..." },
        },
        {
          id: "s2",
          at: 2000,
          action: "click",
          instruction: "点击提交订单",
          url: "https://shop.example/search",
          target: { role: "button", name: "提交订单", selector: "#submit-order" },
        },
      ],
    };

    const episode = compactRecordingEpisode(session);
    expect(episode.steps[0]?.locatorCandidates?.[0]).toMatchObject({
      role: "textbox",
      name: "Keyword",
      placeholder: "Search...",
    });
    expect(episode.steps[0]?.riskHint).toBe("reversible-write");
    expect(episode.steps[1]?.riskHint).toBe("commit");

    const compiled = compileEpisodeToSkillSteps(episode);
    expect(compiled).toHaveLength(2);
    expect(compiled[1]?.riskHint).toBe("commit");
    expect(hasCompiledDeterministicPlan(makeGuide(compiled))).toBe(true);
  });

  it("executes a compiled multi-step micro-skill deterministically end-to-end in 1 call", async () => {
    document.body.innerHTML = `
      <main>
        <input id="kw" aria-label="Keyword" type="text" />
        <select id="cat" aria-label="Category">
          <option value="all">All</option>
          <option value="books">Books</option>
        </select>
        <button id="apply" type="button">Apply Filter</button>
        <div id="output"></div>
      </main>
    `;
    document.getElementById("apply")?.addEventListener("click", () => {
      const done = document.createElement("div");
      done.className = "filter-applied";
      done.textContent = "Filtered Books";
      document.getElementById("output")?.appendChild(done);
    });

    const executor = new ContentPageExecutor(document, "skill-det-doc");
    try {
      const guide = makeGuide([
        {
          action: "input",
          parameter: "keyword",
          instruction: "输入关键词",
          locatorCandidates: [{ role: "textbox", label: "Keyword" }],
          riskHint: "reversible-write",
        },
        {
          action: "select",
          parameter: "category",
          instruction: "选择分类",
          locatorCandidates: [{ role: "combobox", label: "Category" }],
          riskHint: "reversible-write",
        },
        {
          action: "click",
          instruction: "点击应用筛选",
          locatorCandidates: [{ role: "button", name: "Apply Filter" }],
          postCondition: { selectorVisible: ".filter-applied" },
          riskHint: "reversible-write",
        },
      ]);

      const result = await executeDeterministicSkillGuide(
        guide,
        { keyword: "Compilers", category: "books" },
        {
          target: TEST_TARGET,
          send: async (_target, command, signal) => executor.execute(command, signal),
        },
      );

      expect(result.status).toBe("completed");
      expect(result.completedCount).toBe(3);
      expect(result.remainingSteps).toEqual([]);
      expect((document.getElementById("kw") as HTMLInputElement).value).toBe("Compilers");
      expect((document.getElementById("cat") as HTMLSelectElement).value).toBe("books");
      expect(document.querySelector(".filter-applied")?.textContent).toBe("Filtered Books");
    } finally {
      executor.dispose();
    }
  });

  it("pauses before commit steps without executing them and hands off on locator drift", async () => {
    document.body.innerHTML = `
      <form action="/pay" method="post">
        <input id="kw" aria-label="Keyword" type="text" />
        <button id="pay" type="submit">确认支付</button>
      </form>
    `;
    let paid = false;
    document.getElementById("pay")?.addEventListener("click", () => {
      paid = true;
    });

    const executor = new ContentPageExecutor(document, "skill-det-doc");
    try {
      const commitGuide = makeGuide([
        {
          action: "input",
          parameter: "keyword",
          instruction: "输入备注",
          locatorCandidates: [{ role: "textbox", label: "Keyword" }],
          riskHint: "reversible-write",
        },
        {
          action: "click",
          instruction: "确认支付",
          locatorCandidates: [{ role: "button", name: "确认支付" }],
          riskHint: "reversible-write", // Even if riskHint wasn't marked commit, live classifyTarget must catch it!
        },
      ]);

      const paused = await executeDeterministicSkillGuide(
        commitGuide,
        { keyword: "Order 42" },
        {
          target: TEST_TARGET,
          send: async (_target, command, signal) => executor.execute(command, signal),
        },
      );

      expect(paused.status).toBe("paused_for_commit_approval");
      expect(paused.completedCount).toBe(1);
      expect(paused.pausedStepIndex).toBe(2);
      expect(paused.remainingSteps).toHaveLength(1);
      expect(paid).toBe(false);

      // UI drift test: button name changed -> hands off cleanly with remainingSteps
      const driftedGuide = makeGuide([
        {
          action: "input",
          parameter: "keyword",
          instruction: "输入备注",
          locatorCandidates: [{ role: "textbox", label: "Keyword" }],
          riskHint: "reversible-write",
        },
        {
          action: "click",
          instruction: "点击旧按钮",
          locatorCandidates: [{ role: "button", name: "Legacy Nonexistent Button" }],
          riskHint: "reversible-write",
        },
      ]);
      const handoff = await executeDeterministicSkillGuide(
        driftedGuide,
        { keyword: "Retry" },
        {
          target: TEST_TARGET,
          send: async (_target, command, signal) => executor.execute(command, signal),
        },
      );
      expect(handoff.status).toBe("handoff_to_llm");
      expect(handoff.completedCount).toBe(1);
      expect(handoff.failedStepIndex).toBe(2);
      expect(handoff.remainingSteps).toHaveLength(1);
    } finally {
      executor.dispose();
    }
  });

  it("rejects ambiguous ties in resolveNodeForSkillStep", () => {
    const snap = {
      documentId: "d1",
      revision: 1,
      url: "https://shop.example",
      title: "Shop",
      truncated: false,
      nodes: [
        { index: 1, tag: "button", role: "button", name: "Delete" },
        { index: 2, tag: "button", role: "button", name: "Delete" },
      ],
    };
    const match = resolveNodeForSkillStep(snap, {
      action: "click",
      locatorCandidates: [{ role: "button", name: "Delete" }],
    });
    expect(match).toBeUndefined();
  });
});
