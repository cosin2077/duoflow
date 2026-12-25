import { CanonicalMessageSchema, createId, ToolDefinitionSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import type { ModelEvent, ModelProvider } from "../providers/types";
import {
  detectEnvironmentBlockSignal,
  detectPendingLoadingSignal,
  evaluatePreFinishAudit,
  extractMutationCausalIssue,
} from "./pre-finish-guard";
import { runAgent } from "./run-agent";

function makeMsg(
  conversationId: ReturnType<typeof createId>,
  role: "system" | "user" | "assistant",
  content: string,
) {
  const now = Date.now();
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role,
    content,
    createdAt: now,
    updatedAt: now,
    status: "complete",
    toolCallIds: [],
    artifactIds: [],
    modelArtifactIds: [],
  });
}

function makeTool(name: string, effect: "read" | "write" = "read") {
  return ToolDefinitionSchema.parse({
    name,
    description: name,
    parameters: { type: "object", properties: {} },
    capability: {
      scope: "page",
      effect,
      risk: "low",
      executor: "content",
      replay: "safe",
      permissions: [],
    },
    runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
  });
}

describe("pre-finish-guard", () => {
  it("detects unmistakable WAF/CAPTCHA/geo/error pages without false positives on normal pages", () => {
    const captchaSnap = JSON.stringify({
      url: "https://www.cars.com/shopping/",
      title: "Just a moment...",
      outline: "Verify you are human by completing the action below. Cloudflare Turnstile.",
      nodes: [{ index: 1, role: "button", name: "Verify" }],
    });
    expect(detectEnvironmentBlockSignal(captchaSnap)?.kind).toBe("captcha");

    const geoSnap = JSON.stringify({
      url: "https://www.cvs.com/shop",
      title: "CVS",
      outline: "We are sorry, but this site is not available in your country.",
      nodes: [],
    });
    expect(detectEnvironmentBlockSignal(geoSnap)?.kind).toBe("geo_restricted");

    const normalArticleAboutCaptcha = JSON.stringify({
      url: "https://en.wikipedia.org/wiki/CAPTCHA",
      title: "CAPTCHA - Wikipedia",
      outline: "A CAPTCHA is a type of challenge-response test used in computing...",
      nodes: Array.from({ length: 45 }, (_, i) => ({ index: i + 1, role: "link", name: `L${i}` })),
    });
    expect(detectEnvironmentBlockSignal(normalArticleAboutCaptcha)).toBeUndefined();

    const localhostSnap = JSON.stringify({
      url: "http://localhost:7770/admin",
      title: "Access Denied",
      outline: "403 Forbidden",
      nodes: [],
    });
    expect(detectEnvironmentBlockSignal(localhostSnap)).toBeUndefined();

    const embeddedNavigateBlock = JSON.stringify({
      navigatedTo: "https://www.cars.com/shopping/",
      snapshot: {
        url: "https://www.cars.com/shopping/",
        title: "Just a moment...",
        outline: "Verify you are human by completing the action below.",
        nodeCount: 1,
      },
    });
    expect(detectEnvironmentBlockSignal(embeddedNavigateBlock)?.kind).toBe("captcha");
  });

  it("extracts validation errors and failed mutation HTTP calls from causalDelta", () => {
    const issue = extractMutationCausalIssue(
      "click_element",
      JSON.stringify({
        clicked: true,
        causalDelta: {
          elapsedMs: 120,
          added: [],
          validationErrors: ["Email is required"],
          network: [{ method: "POST", urlPath: "/api/subscribe", status: 422 }],
        },
      }),
    );
    expect(issue).toEqual({
      toolName: "click_element",
      validationErrors: ["Email is required"],
      failedRequests: ["POST /api/subscribe -> 422"],
    });

    const clean = extractMutationCausalIssue(
      "click_element",
      JSON.stringify({
        clicked: true,
        causalDelta: {
          elapsedMs: 80,
          added: ["Subscribed"],
          network: [{ method: "POST", urlPath: "/api/subscribe", status: 200 }],
        },
      }),
    );
    expect(clean).toBeUndefined();
  });

  it("triggers pre-finish audit for missing JSON, unresolved mutation error, open todo, or high-turn multi-constraint task", () => {
    expect(
      evaluatePreFinishAudit({
        userInstruction: "Return a JSON object with keys username and count.",
        assistantDraft: "I found the item and will now finish.",
        browserInteractionCalls: 3,
        browserMutationCalls: 0,
      })?.reason,
    ).toBe("json_format");

    expect(
      evaluatePreFinishAudit({
        userInstruction: "Subscribe to the newsletter",
        assistantDraft: "Done, subscribed!",
        browserInteractionCalls: 2,
        browserMutationCalls: 1,
        lastMutationIssue: {
          toolName: "click_element",
          validationErrors: ["Please enter a valid email address."],
          failedRequests: [],
        },
      })?.reason,
    ).toBe("mutation_causal_error");

    expect(
      evaluatePreFinishAudit({
        userInstruction: "Filter products",
        assistantDraft: "Here are the products.",
        browserInteractionCalls: 3,
        browserMutationCalls: 2,
        statusInput: {
          notebook: {
            todo: [{ id: "1", text: "Apply >= 4 stars filter", status: "pending" }],
          },
        },
      })?.reason,
    ).toBe("open_notebook_todo");

    expect(
      evaluatePreFinishAudit({
        userInstruction:
          "Find the cheapest black sofa under $900 sorted by price low to high with at least 4 stars and leather finish near zip code 10019.",
        assistantDraft: "I added the sofa to the cart.",
        browserInteractionCalls: 7,
        browserMutationCalls: 4,
      })?.reason,
    ).toBe("multi_constraint_audit");

    // Skips when already verified in notebook or when reporting a CAPTCHA/geo block
    expect(
      evaluatePreFinishAudit({
        userInstruction:
          "Find the cheapest black sofa under $900 sorted by price low to high with at least 4 stars and leather finish near zip code 10019.",
        assistantDraft: "I added the sofa to the cart.",
        browserInteractionCalls: 7,
        browserMutationCalls: 4,
        statusInput: { notebook: { verification: "verified" } },
      }),
    ).toBeUndefined();

    expect(
      evaluatePreFinishAudit({
        userInstruction:
          "Find the cheapest black sofa under $900 sorted by price low to high with at least 4 stars and leather finish.",
        assistantDraft: "Access denied by Cloudflare CAPTCHA — please complete verification.",
        browserInteractionCalls: 7,
        browserMutationCalls: 2,
      }),
    ).toBeUndefined();
  });

  it("integrates pre-finish audit once in runAgent and enforces JSON delivery without looping", async () => {
    const convId = createId("conversation");
    let turnIndex = 0;
    const seenControlSources: string[] = [];

    const provider: ModelProvider = {
      profile: {
        id: "p1",
        name: "mock",
        kind: "openai-compatible",
        baseUrl: "https://example.invalid/v1",
        model: "mock-model",
        translationModel: "",
        visionModel: "",
        contextWindow: 128_000,
        maxTurns: 20,
      },
      async *stream(request): AsyncIterable<ModelEvent> {
        turnIndex += 1;
        const tail = request.messages.at(-1);
        if (tail && typeof tail.content === "string" && tail.content.includes("pre-finish-audit")) {
          seenControlSources.push("pre-finish-audit");
        }
        if (turnIndex === 1) {
          yield {
            type: "tool-call",
            id: "tc_1",
            name: "page_snapshot",
            arguments: {},
          };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        if (turnIndex === 2) {
          // Draft misses required JSON format
          yield { type: "text", delta: "Found Alice with 3 comments." };
          yield { type: "finish", reason: "stop" };
          return;
        }
        // Corrected structured JSON after 1x pre-finish audit
        yield { type: "text", delta: '{"username":"Alice","count":3}' };
        yield { type: "finish", reason: "stop" };
      },
    };

    const result = await runAgent({
      runId: createId("run"),
      messages: [
        makeMsg(convId, "system", "You are a browser agent."),
        makeMsg(convId, "user", "Return a JSON object with keys username and count."),
      ],
      tools: [makeTool("page_snapshot", "read")],
      provider,
      dispatcher: {
        async dispatch() {
          return {
            ok: true,
            observation: JSON.stringify({
              url: "https://example.com/post",
              title: "Post",
              nodes: [{ index: 1, role: "link", name: "Alice" }],
            }),
          };
        },
      },
      checkpoint: async () => {},
      maxTurns: 6,
    });

    expect(result.status).toBe("completed");
    expect(seenControlSources).toEqual(["pre-finish-audit"]);
    expect(result.messages.at(-1)?.content).toBe('{"username":"Alice","count":3}');
    expect(result.turns).toBe(3);
  });

  it("detects pending page loading placeholders without false positives on normal content", () => {
    expect(
      detectPendingLoadingSignal(
        "page_snapshot",
        JSON.stringify({
          url: "https://example.com/finance",
          title: "Stock Quote",
          outline: "ACME Corp\nLoading Data\nOverview",
          nodes: [{ index: 1, role: "link", name: "Overview" }],
        }),
      ),
    ).toEqual({ toolName: "page_snapshot", indicator: "Loading Data" });

    expect(
      detectPendingLoadingSignal(
        "page_snapshot",
        JSON.stringify({
          url: "https://example.com/flights",
          title: "Search",
          alerts: ["Fetching Results..."],
          outline: "Flights from NYC to LAX",
          nodes: [],
        }),
      ),
    ).toEqual({ toolName: "page_snapshot", indicator: "Fetching Results..." });

    expect(
      detectPendingLoadingSignal(
        "click_element",
        JSON.stringify({
          clicked: true,
          causalDelta: {
            elapsedMs: 120,
            added: ["正在加载..."],
          },
        }),
      ),
    ).toEqual({ toolName: "click_element", indicator: "正在加载..." });

    expect(
      detectPendingLoadingSignal(
        "navigate",
        JSON.stringify({
          navigatedTo: "https://example.com/results",
          snapshot: {
            url: "https://example.com/results",
            title: "Results",
            nodes: [{ index: 1, role: "progressbar", name: "Loading results" }],
          },
        }),
      ),
    ).toEqual({ toolName: "navigate", indicator: "Loading results" });

    // Negative cases: normal article text, Load more buttons, and step progress bars must not trigger.
    expect(
      detectPendingLoadingSignal(
        "page_snapshot",
        JSON.stringify({
          url: "https://example.com/article",
          title: "Warehouse Guide",
          outline:
            "A loading dock is an area where trucks are loaded.\nTop loading washing machine\nLoad more results\nLoading time: 0.3s",
          nodes: [
            { index: 1, role: "button", name: "Load more" },
            { index: 2, role: "progressbar", name: "Step 2 of 4" },
          ],
        }),
      ),
    ).toBeUndefined();
  });

  it("intercepts premature finish on pending loading state in runAgent, waits for settled snapshot, and never loops", async () => {
    const convId = createId("conversation");
    let turnIndex = 0;
    let snapshotCount = 0;
    const auditMessages: string[] = [];

    const provider: ModelProvider = {
      profile: {
        id: "p1",
        name: "mock",
        kind: "openai-compatible",
        baseUrl: "https://example.invalid/v1",
        model: "mock-model",
        translationModel: "",
        visionModel: "",
        contextWindow: 128_000,
        maxTurns: 20,
      },
      async *stream(request): AsyncIterable<ModelEvent> {
        turnIndex += 1;
        const tail = request.messages.at(-1);
        if (tail && typeof tail.content === "string" && tail.content.includes("pre-finish-audit")) {
          auditMessages.push(tail.content);
        }
        if (turnIndex === 1) {
          yield { type: "tool-call", id: "tc_load_1", name: "page_snapshot", arguments: {} };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        if (turnIndex === 2) {
          // Model tries to finish while snapshot still says "Fetching Results..."
          yield { type: "text", delta: "No results found on this page." };
          yield { type: "finish", reason: "stop" };
          return;
        }
        if (turnIndex === 3) {
          // After pending_page_loading intercept, model re-snapshots and sees loaded results
          yield { type: "tool-call", id: "tc_load_2", name: "page_snapshot", arguments: {} };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        yield { type: "text", delta: "Loaded result: Flight #42 ($299)." };
        yield { type: "finish", reason: "stop" };
      },
    };

    const result = await runAgent({
      runId: createId("run"),
      messages: [
        makeMsg(convId, "system", "You are a browser agent."),
        makeMsg(convId, "user", "Check the flight price."),
      ],
      tools: [makeTool("page_snapshot", "read")],
      provider,
      dispatcher: {
        async dispatch() {
          snapshotCount += 1;
          if (snapshotCount === 1) {
            return {
              ok: true,
              observation: JSON.stringify({
                url: "https://example.com/flights",
                title: "Flights",
                outline: "Flights\nFetching Results...",
                nodes: [{ index: 1, role: "button", name: "Filter" }],
              }),
            };
          }
          return {
            ok: true,
            observation: JSON.stringify({
              url: "https://example.com/flights",
              title: "Flights",
              outline: "Flights\nFlight #42 — $299",
              nodes: [{ index: 1, role: "link", name: "Flight #42" }],
            }),
          };
        },
      },
      checkpoint: async () => {},
      maxTurns: 8,
    });

    expect(result.status).toBe("completed");
    expect(auditMessages).toHaveLength(1);
    expect(auditMessages[0]).toContain("Fetching Results...");
    expect(result.messages.at(-1)?.content).toBe("Loaded result: Flight #42 ($299).");
    expect(result.turns).toBe(4);
  });

  it("never loops on a permanently visible loading widget after 1 pending_page_loading audit", async () => {
    const convId = createId("conversation");
    let turnIndex = 0;

    const provider: ModelProvider = {
      profile: {
        id: "p1",
        name: "mock",
        kind: "openai-compatible",
        baseUrl: "https://example.invalid/v1",
        model: "mock-model",
        translationModel: "",
        visionModel: "",
        contextWindow: 128_000,
        maxTurns: 20,
      },
      async *stream(): AsyncIterable<ModelEvent> {
        turnIndex += 1;
        if (turnIndex === 1) {
          yield { type: "tool-call", id: "tc_perm_1", name: "page_snapshot", arguments: {} };
          yield { type: "finish", reason: "tool_calls" };
          return;
        }
        yield { type: "text", delta: "Confirmed: main content is visible despite sidebar widget." };
        yield { type: "finish", reason: "stop" };
      },
    };

    const result = await runAgent({
      runId: createId("run"),
      messages: [
        makeMsg(convId, "system", "You are a browser agent."),
        makeMsg(convId, "user", "Read the page."),
      ],
      tools: [makeTool("page_snapshot", "read")],
      provider,
      dispatcher: {
        async dispatch() {
          return {
            ok: true,
            observation: JSON.stringify({
              url: "https://example.com/dashboard",
              title: "Dashboard",
              outline: "Main Content: OK\nLoading...",
              nodes: [{ index: 1, role: "link", name: "Home" }],
            }),
          };
        },
      },
      checkpoint: async () => {},
      maxTurns: 6,
    });

    expect(result.status).toBe("completed");
    expect(result.turns).toBe(3);
  });
});
