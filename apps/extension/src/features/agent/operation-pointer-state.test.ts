// @vitest-environment node
import { createHash } from "node:crypto";
import { createContext, Script } from "node:vm";
import { AgentRunSchema, type ConversationActivityPhase, createId } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";
import { tryReadUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";
import {
  operationPointerPresentation,
  selectOperationPointerActivity,
} from "./operation-pointer-state";

const fixed = "8dcf9eecec288abcf55e9ce8f3055e094d0535aa";
const source = (
  await tryReadUpstreamFile("userscript/tampermonkey.web-assist.js", undefined, fixed)
)?.toString("utf8");
function region(from: string, to: string) {
  if (!source) throw Error("fixed upstream region unavailable");
  const start = source.indexOf(from),
    end = source.indexOf(to, start + from.length);
  if (start < 0 || end <= start) throw Error("fixed upstream region unavailable");
  return source.slice(start, end);
}
const fixedRegion = source
  ? `${region("  const CONVERSATION_ACTIVITY_LABELS = {", "\n  };")}\n  };` +
    region("  function deriveConversationActivity(", "  function sanitizeTaskErrorMessage(") +
    region(
      "  function agentOperationPointerActivityPresentation(",
      "  function syncAgentOperationPointerActivity(",
    )
  : "";
const context = createContext({});
if (source) {
  new Script(
    `${fixedRegion}\nglobalThis.presentation=agentOperationPointerActivityPresentation`,
  ).runInContext(context);
}
const oracle = context.presentation as (state: unknown) => Record<string, unknown>;
const phases: ConversationActivityPhase[] = [
  "queued",
  "preparing",
  "requesting",
  "streaming",
  "approval",
  "tool",
  "waiting",
  "retrying",
  "compacting",
  "steering",
  "stopping",
];
function run(status = "running", phase?: ConversationActivityPhase, detail = "") {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status,
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "pointer-test-document",
      url: "https://fixture.test",
    },
    revision: 0,
    eventSequence: 0,
    createdAt: 1,
    updatedAt: 1,
    ...(phase ? { activity: { phase, detail, startedAt: 1 } } : {}),
  });
}
describe.skipIf(!source)("fixed 0.78.13 pointer state", () => {
  it("pins the actual upstream functions and labels", () => {
    expect(createHash("sha256").update(fixedRegion).digest("hex")).toBe(
      "4a0eb5a3d5e9991badbbf508f0d80c6546a6a310cdb881f5cdf39ac8681f90ad",
    );
  });
  it.each(phases)(
    "matches active %s phase presentation and explicit pause eligibility",
    (phase) => {
      const native = operationPointerPresentation(run("running", phase));
      expect(native).toMatchObject(
        oracle({
          activity: { phase, detail: "", startedAt: 1 },
          controller: { signal: { aborted: false } },
          autoSteerController: { signal: { aborted: false } },
        }),
      );
    },
  );
  it.each(["tool", "approval"] as const)(
    "retains bounded, whitespace-normalized %s details",
    (phase) => {
      const detail = `  first\n second  ${"detail".repeat(30)}`;
      expect(operationPointerPresentation(run("waiting_tool", phase, detail))).toMatchObject(
        oracle({ activity: { phase, detail }, controller: { signal: { aborted: false } } }),
      );
    },
  );
  it.each([
    ["completed", "success"],
    ["failed", "error"],
    ["aborted", "aborted"],
  ] as const)("preserves %s outcome despite stale activity", (status, outcome) => {
    expect(operationPointerPresentation(run(status, "streaming"))).toMatchObject(
      oracle({ agentOperationPointerOutcome: outcome }),
    );
  });
  it("does not assign a draft a running controller or pause a stopping run", () => {
    expect(operationPointerPresentation(run("created"))).toMatchObject({
      phase: "idle",
      active: false,
      canPause: false,
    });
    expect(operationPointerPresentation(run("running", "tool"), true)).toMatchObject({
      phase: "stopping",
      canPause: false,
    });
  });
  it("keeps the active foreground owner and drops it when Main switches or Inline closes", () => {
    const main = run("running", "requesting"),
      inline = run("running", "streaming"),
      replacement = run("created");
    expect(selectOperationPointerActivity({ main, inline, currentOwnerId: main.id }).runId).toBe(
      main.id,
    );
    expect(
      selectOperationPointerActivity({ main: replacement, inline, currentOwnerId: main.id }),
    ).toMatchObject({ runId: inline.id, surface: "inline" });
    expect(
      selectOperationPointerActivity({ main: replacement, currentOwnerId: inline.id }),
    ).toMatchObject({ runId: replacement.id, surface: "main", phase: "idle" });
  });
});
