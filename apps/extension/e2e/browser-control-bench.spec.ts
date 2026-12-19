import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { summarizeEvalCases } from "../../../scripts/agent-eval-compare.mjs";
import { BENCH_UPLOAD_CONTENT } from "../../../scripts/browser-bench-fixture.mjs";
import { startBrowserBenchServer } from "../../../scripts/browser-bench-server.mjs";
import { readExtensionBuildMeta } from "../../../scripts/eval-env.mjs";
import { DUOFLOW_VERSION } from "../src/version";
import { type ExtensionHarness, expect, test, trustedRpc } from "./fixtures/extension";
import type { ProviderFixtureServer, ProviderMessage } from "./fixtures/provider-server";

interface BenchCaseResult {
  id: string;
  phase: string;
  category: string;
  passed: boolean;
  elapsedMs: number | null;
  snapshotBytes: number | null;
  snapshotTokens: number | null;
  toolCalls: number;
  llmTurns: number;
  error: string | null;
  metrics: Record<string, unknown>;
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function unpack(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    const parsed = JSON.parse(value) as { payload?: unknown };
    return parsed.payload === undefined ? parsed : unpack(parsed.payload);
  } catch {
    return value;
  }
}

function toolMessages(messages: ProviderMessage[]): Array<{ raw: string; data: unknown }> {
  return messages
    .filter(({ role }) => role === "tool")
    .map(({ content }) => {
      const raw = typeof content === "string" ? content : JSON.stringify(content);
      return { raw, data: unpack(raw) };
    });
}

function extractNodesFromPreview(
  preview: string,
): Array<{ index?: number; tag?: string; role?: string; name?: string; type?: string }> {
  const marker = /"nodes"\s*:\s*\[/u.exec(preview);
  if (!marker) return [];
  const nodes: Array<{
    index?: number;
    tag?: string;
    role?: string;
    name?: string;
    type?: string;
  }> = [];
  let index = marker.index + marker[0].length;
  while (index < preview.length) {
    while (index < preview.length && /[\s,]/u.test(preview[index] ?? "")) index += 1;
    if (preview[index] !== "{") break;
    const start = index;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let closed = false;
    for (; index < preview.length; index += 1) {
      const ch = preview[index] ?? "";
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}" && --depth === 0) {
        index += 1;
        closed = true;
        break;
      }
    }
    if (!closed) break;
    try {
      const parsed = JSON.parse(preview.slice(start, index)) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        nodes.push(
          parsed as { index?: number; tag?: string; role?: string; name?: string; type?: string },
        );
      }
    } catch {
      break;
    }
  }
  return nodes;
}

function parseOutlineNodes(
  outline: string,
): Array<{ index?: number; tag?: string; role?: string; name?: string; type?: string }> {
  const nodes: Array<{
    index?: number;
    tag?: string;
    role?: string;
    name?: string;
    type?: string;
  }> = [];
  // Matches reading-order outline control tokens, e.g.:
  //   [1] textbox "Email" = "[redacted]" (password)
  //   *[4] combobox "Country" options: Germany | France
  //   [2] button "Attach Receipt" (file)
  const tokenPattern =
    /\*?\[(\d+)\]\s+([a-zA-Z0-9_-]+)(?:\s+"([^"]*)")?((?:(?!\*?\[\d+\]\s+)[^\n])*)/gu;
  for (const match of outline.matchAll(tokenPattern)) {
    const index = Number(match[1]);
    const role = (match[2] ?? "").toLowerCase();
    const name = match[3] ?? "";
    const tail = match[4] ?? "";
    const parenMatch = /\(([^)]+)\)/u.exec(tail);
    const stateSet = new Set(
      (parenMatch?.[1] ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    const hasOptions = /\boptions:/u.test(tail);

    let tag = role;
    let type = "";
    if (stateSet.has("file")) {
      tag = "input";
      type = "file";
    } else if (stateSet.has("password")) {
      tag = "input";
      type = "password";
    } else if (stateSet.has("date")) {
      tag = "input";
      type = "date";
    } else if (stateSet.has("time")) {
      tag = "input";
      type = "time";
    } else if (stateSet.has("datetime-local")) {
      tag = "input";
      type = "datetime-local";
    } else if (role === "slider") {
      tag = "input";
      type = "range";
    } else if (role === "combobox" && hasOptions) {
      tag = "select";
    } else if (role === "listbox" && hasOptions) {
      tag = "select";
    } else if (role === "textbox" || role === "searchbox" || role === "spinbutton") {
      tag = "input";
      type = "text";
    } else if (role === "checkbox" || role === "radio") {
      tag = "input";
      type = role;
    } else if (role === "button") {
      tag = "button";
    } else if (role === "link") {
      tag = "a";
    }
    nodes.push({ index, tag, role, name, type });
  }
  return nodes;
}

function extractNodes(
  snapshotData: unknown,
): Array<{ index?: number; tag?: string; role?: string; name?: string; type?: string }> {
  if (snapshotData && typeof snapshotData === "object") {
    const record = snapshotData as Record<string, unknown>;
    if (typeof record.outline === "string" && record.outline.length > 0) {
      return parseOutlineNodes(record.outline);
    }
    if (Array.isArray(record.nodes)) {
      return record.nodes as Array<{
        index?: number;
        tag?: string;
        role?: string;
        name?: string;
        type?: string;
      }>;
    }
    if (record.resultType === "file" && typeof record.preview === "string") {
      const fromJson = extractNodesFromPreview(record.preview);
      if (fromJson.length > 0) return fromJson;
      return parseOutlineNodes(record.preview);
    }
    for (const value of Object.values(record)) {
      if (value && typeof value === "object") {
        const nested = extractNodes(value);
        if (nested.length > 0) return nested;
      }
    }
  }
  return [];
}

function measureSnapshotPayload(
  raw: string,
  data: unknown,
): { bytes: number; tokens: number } | null {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (typeof record.outline === "string" && record.outline.length > 0) {
      const bytes = Buffer.byteLength(raw, "utf8");
      return { bytes, tokens: estimateTokens(raw) };
    }
    if (
      record.resultType === "file" &&
      typeof record.preview === "string" &&
      (record.preview.includes('"nodes"') || record.preview.includes('"outline"'))
    ) {
      const bytes =
        typeof record.sizeBytes === "number" && record.sizeBytes > 0
          ? record.sizeBytes
          : Buffer.byteLength(record.preview, "utf8");
      return { bytes, tokens: Math.ceil(bytes / 4) };
    }
    if (Array.isArray(record.nodes)) {
      const bytes = Buffer.byteLength(raw, "utf8");
      return { bytes, tokens: estimateTokens(raw) };
    }
  }
  if (raw.includes('"nodes"') || raw.includes('"outline"')) {
    const bytes = Buffer.byteLength(raw, "utf8");
    return { bytes, tokens: estimateTokens(raw) };
  }
  return null;
}

function findIdx(
  snapshotData: unknown,
  predicate: (node: {
    index?: number;
    tag?: string;
    role?: string;
    name?: string;
    type?: string;
  }) => boolean,
): number | undefined {
  const nodes = extractNodes(snapshotData);
  const found = nodes.find(predicate);
  return typeof found?.index === "number" ? found.index : undefined;
}

function tool(name: string, args: Record<string, unknown>) {
  return { name, args };
}

async function configureAutonomousMode(extension: ExtensionHarness) {
  const options = await extension.openExtensionPage("options.html");
  try {
    const settings = (await trustedRpc(options, "settings.get", {})) as {
      agent: Record<string, unknown>;
    };
    await trustedRpc(options, "settings.agent.save", {
      settings: {
        ...settings.agent,
        executionMode: "autonomous",
        fullAccessEnabled: true,
        autoSteering: false,
      },
    });
  } finally {
    await options.close();
  }
}

async function findTabIdByUrl(extension: ExtensionHarness, url: string): Promise<number> {
  const worker = await extension.worker();
  const tabId = await worker.evaluate(async (targetUrl) => {
    const tabs = await chrome.tabs.query({});
    const match = tabs.find((tab) => tab.url === targetUrl);
    return match?.id;
  }, url);
  if (typeof tabId !== "number") {
    throw new Error(`Could not resolve Chrome tabId for ${url}`);
  }
  return tabId;
}

async function runScriptedCase(params: {
  extension: ExtensionHarness;
  controlPage: Awaited<ReturnType<ExtensionHarness["openExtensionPage"]>>;
  providerServer: ProviderFixtureServer;
  url: string;
  prompt: string;
  timeoutMs: number;
  backgroundTab?: boolean;
  onTimeout?: () => Promise<void>;
  responder: (
    step: number,
    obs: Array<{ raw: string; data: unknown }>,
  ) => { name: string; args: Record<string, unknown> } | { content: string };
}) {
  const {
    extension,
    controlPage,
    providerServer,
    url,
    prompt,
    timeoutMs,
    backgroundTab,
    onTimeout,
    responder,
  } = params;
  let llmTurns = 0;
  let lastSnapshotBytes: number | null = null;
  let lastSnapshotTokens: number | null = null;
  const stepErrors: string[] = [];
  let decoyPage: Awaited<ReturnType<typeof extension.context.newPage>> | undefined;

  providerServer.agentResponder = ({ prompt: incoming, messages }) => {
    if (incoming !== prompt) return undefined;
    llmTurns += 1;
    const obs = toolMessages(messages);
    const latest = obs.at(-1);
    if (latest) {
      const measured = measureSnapshotPayload(latest.raw, latest.data);
      if (measured) {
        lastSnapshotBytes = measured.bytes;
        lastSnapshotTokens = measured.tokens;
      }
      if (
        latest.raw.includes("PERMISSION_DENIED") ||
        latest.raw.includes("STALE_TARGET") ||
        latest.raw.includes("NOT_FOUND") ||
        latest.raw.includes("error")
      ) {
        stepErrors.push(latest.raw.slice(0, 300));
      }
    }
    return responder(obs.length, obs);
  };

  await extension.page.goto(url);
  await extension.page.bringToFront();
  const targetTabId = await findTabIdByUrl(extension, url);

  if (backgroundTab) {
    decoyPage = await extension.context.newPage();
    await decoyPage.setContent("<h1>Foreground Decoy Tab</h1>");
    await decoyPage.bringToFront();
  }

  try {
    const started = performance.now();
    const snapshot = (await trustedRpc(controlPage, "agent.start", {
      prompt,
      targetTabId,
    })) as { run: { id: string } };
    const runId = snapshot.run.id;

    const deadline = Date.now() + timeoutMs;
    let finalStatus = "timeout";

    while (Date.now() < deadline) {
      const runs = (await trustedRpc(controlPage, "run.list", {})) as Array<{
        id: string;
        status: string;
      }>;
      const run = runs.find((candidate) => candidate.id === runId);
      if (run) {
        const pending = await trustedRpc(controlPage, "agent.approval.get", { runId }).catch(
          () => null,
        );
        if (pending) {
          await trustedRpc(controlPage, "agent.approval.resolve", {
            runId,
            decision: "approve",
          }).catch(() => {});
        }
        if (["completed", "failed", "aborted", "uncertain"].includes(run.status)) {
          finalStatus = run.status;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    const elapsedMs = Math.round(performance.now() - started);
    if (finalStatus === "timeout") {
      if (onTimeout) await onTimeout().catch(() => {});
      await extension.rpc("agent.stop", { runId }).catch(() => {});
    }

    const calls = (await extension.toolCalls()).filter((c) => c.runId === runId);

    return {
      runId,
      finalStatus,
      elapsedMs,
      llmTurns,
      toolCalls: calls.length,
      calls,
      snapshotBytes: lastSnapshotBytes,
      snapshotTokens: lastSnapshotTokens,
      stepErrors,
    };
  } finally {
    delete providerServer.agentResponder;
    if (decoyPage) await decoyPage.close().catch(() => {});
  }
}

test("runs 16-case real-Chromium browser-control benchmark and writes JSON scorecard", async ({
  extension,
  providerServer,
}) => {
  const server = await startBrowserBenchServer();
  const results: BenchCaseResult[] = [];
  await extension.configureProvider(providerServer.primaryUrl);
  await configureAutonomousMode(extension);
  const controlPage = await extension.openExtensionPage("sidepanel.html");

  const runCase = async (
    id: string,
    phase: string,
    category: string,
    executor: () => Promise<{
      passed: boolean;
      elapsedMs: number;
      snapshotBytes: number | null;
      snapshotTokens: number | null;
      toolCalls: number;
      llmTurns: number;
      error: string | null;
      metrics?: Record<string, unknown>;
    }>,
  ) => {
    server.fixture.reset(id);
    try {
      const outcome = await executor();
      results.push({
        id,
        phase,
        category,
        passed: outcome.passed,
        elapsedMs: outcome.elapsedMs,
        snapshotBytes: outcome.snapshotBytes,
        snapshotTokens: outcome.snapshotTokens,
        toolCalls: outcome.toolCalls,
        llmTurns: outcome.llmTurns,
        error: outcome.error,
        metrics: outcome.metrics ?? {},
      });
      console.log(
        `  [${outcome.passed ? "PASS" : "FAIL"}] ${id.padEnd(28)} (${phase}) ${String(outcome.elapsedMs).padStart(5)}ms | calls=${outcome.toolCalls}${outcome.error ? ` | ${outcome.error}` : ""}`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      results.push({
        id,
        phase,
        category,
        passed: false,
        elapsedMs: null,
        snapshotBytes: null,
        snapshotTokens: null,
        toolCalls: 0,
        llmTurns: 0,
        error: msg,
        metrics: { harnessError: true },
      });
      console.log(`  [ERR ] ${id.padEnd(28)} (${phase}) | ${msg}`);
    }
  };

  try {
    // 1. sensitive-input-top (P0)
    await runCase("sensitive-input-top", "P0", "input", async () => {
      let pwIdx = 1;
      let otpIdx = 2;
      let btnIdx = 3;
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/sensitive-input-top`,
        prompt: "BENCH_sensitive-input-top",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            pwIdx = findIdx(obs[0]?.data, (n) => n.type === "password") ?? 1;
            otpIdx = findIdx(obs[0]?.data, (n) => n.tag === "input" && n.type !== "password") ?? 2;
            btnIdx = findIdx(obs[0]?.data, (n) => n.tag === "button") ?? 3;
            return tool("input_text", { idx: pwIdx, text: "Secr3t!Pass" });
          }
          if (step === 2) return tool("input_text", { idx: otpIdx, text: "482913" });
          if (step === 3) return tool("click_element", { idx: btnIdx });
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("sensitive-input-top");
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed ? null : (r.stepErrors[0] ?? `status=${r.finalStatus}`),
      };
    });

    // 2. constrained-date-time (P0)
    await runCase("constrained-date-time", "P0", "input", async () => {
      let dateIdx = 1;
      let timeIdx = 2;
      let rangeIdx = 3;
      let btnIdx = 4;
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/constrained-date-time`,
        prompt: "BENCH_constrained-date-time",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            dateIdx = findIdx(obs[0]?.data, (n) => n.type === "date") ?? 1;
            timeIdx = findIdx(obs[0]?.data, (n) => n.type === "time") ?? 2;
            rangeIdx = findIdx(obs[0]?.data, (n) => n.type === "range") ?? 3;
            btnIdx = findIdx(obs[0]?.data, (n) => n.tag === "button") ?? 4;
            return tool("input_text", { idx: dateIdx, text: "2026-10-14" });
          }
          if (step === 2) return tool("input_text", { idx: timeIdx, text: "14:30" });
          if (step === 3) return tool("input_text", { idx: rangeIdx, text: "8" });
          if (step === 4) return tool("click_element", { idx: btnIdx });
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("constrained-date-time");
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed
          ? null
          : (r.stepErrors[0] ??
            `submitted=${JSON.stringify(server.fixture.getState("constrained-date-time").submitted)}`),
      };
    });

    // 3. clear-input-empty (P0)
    await runCase("clear-input-empty", "P0", "input", async () => {
      let noteIdx = 1;
      let btnIdx = 2;
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/clear-input-empty`,
        prompt: "BENCH_clear-input-empty",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            noteIdx = findIdx(obs[0]?.data, (n) => n.tag === "input") ?? 1;
            btnIdx = findIdx(obs[0]?.data, (n) => n.tag === "button") ?? 2;
            return tool("input_text", { idx: noteIdx, text: "" });
          }
          if (step === 2) return tool("click_element", { idx: btnIdx });
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("clear-input-empty");
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed
          ? null
          : `submitted=${JSON.stringify(server.fixture.getState("clear-input-empty").submitted)}`,
      };
    });

    // 4. combobox-focus-redirect (P0)
    await runCase("combobox-focus-redirect", "P0", "input", async () => {
      let comboIdx = 1;
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/combobox-focus-redirect`,
        prompt: "BENCH_combobox-focus-redirect",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            comboIdx = findIdx(obs[0]?.data, (n) => n.role === "combobox") ?? 1;
            // Directly type into the combobox trigger (which clicks & redirects focus to overlay input)
            return tool("input_text", { idx: comboIdx, text: "Zurich" });
          }
          if (step === 2) return tool("page_snapshot", {});
          if (step === 3) {
            const optIdx = findIdx(obs[2]?.data, (n) => (n.name ?? "").includes("Zurich"));
            if (!optIdx) return { content: "option-missing" };
            return tool("click_element", { idx: optIdx });
          }
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("combobox-focus-redirect");
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed ? null : (r.stepErrors[0] ?? `status=${r.finalStatus}`),
      };
    });

    // 5. shadow-dom-hit-click (P0)
    await runCase("shadow-dom-hit-click", "P0", "click", async () => {
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/shadow-dom-hit-click`,
        prompt: "BENCH_shadow-dom-hit-click",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            const btnIdx =
              findIdx(obs[0]?.data, (n) => (n.name ?? "").includes("Approve Inside Shadow")) ?? 1;
            return tool("click_element", { idx: btnIdx });
          }
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("shadow-dom-hit-click");
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed ? null : (r.stepErrors[0] ?? `status=${r.finalStatus}`),
      };
    });

    // 6. occluded-cookie-banner (P0)
    await runCase("occluded-cookie-banner", "P0", "click", async () => {
      let clickError = "";
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/occluded-cookie-banner`,
        prompt: "BENCH_occluded-cookie-banner",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            const btnIdx =
              findIdx(obs[0]?.data, (n) => (n.name ?? "").includes("Launch Rocket")) ?? 1;
            return tool("click_element", { idx: btnIdx });
          }
          if (step === 2) {
            clickError = obs[1]?.raw ?? "";
            return { content: "done" };
          }
          return { content: "done" };
        },
      });
      const passed = server.fixture.verify("occluded-cookie-banner", { errorMessage: clickError });
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed ? null : `Blocker not identified in error: ${clickError.slice(0, 220)}`,
      };
    });

    // 7. select-fuzzy-and-options (P0)
    await runCase("select-fuzzy-and-options", "P0", "select", async () => {
      let selIdx = 1;
      let btnIdx = 2;
      let invalidErr = "";
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/select-fuzzy-and-options`,
        prompt: "BENCH_select-fuzzy-and-options",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            selIdx = findIdx(obs[0]?.data, (n) => n.tag === "select") ?? 1;
            btnIdx = findIdx(obs[0]?.data, (n) => n.tag === "button") ?? 2;
            // First try an invalid option to check if error lists valid options
            return tool("select_option", { idx: selIdx, value: "NonExistentLand" });
          }
          if (step === 2) {
            invalidErr = obs[1]?.raw ?? "";
            // Now try case-insensitive prefix match ("switz")
            return tool("select_option", { idx: selIdx, value: "switz" });
          }
          if (step === 3) return tool("click_element", { idx: btnIdx });
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("select-fuzzy-and-options", {
        invalidOptionError: invalidErr,
      });
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed
          ? null
          : `invalidErr=${invalidErr.slice(0, 140)} | submitted=${JSON.stringify(server.fixture.getState("select-fuzzy-and-options").submitted)}`,
      };
    });

    // 8. css-hover-menu (P0)
    await runCase("css-hover-menu", "P0", "hover", async () => {
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/css-hover-menu`,
        prompt: "BENCH_css-hover-menu",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            const triggerIdx =
              findIdx(obs[0]?.data, (n) => (n.name ?? "").includes("Account Menu")) ?? 1;
            return tool("hover_element", { idx: triggerIdx });
          }
          if (step === 2) return tool("page_snapshot", {});
          if (step === 3) {
            const itemIdx = findIdx(obs[2]?.data, (n) =>
              (n.name ?? "").includes("Export Audit Log"),
            );
            if (!itemIdx) return { content: "hover-menu-did-not-open" };
            return tool("click_element", { idx: itemIdx });
          }
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("css-hover-menu");
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed ? null : "CSS :hover menu did not reveal child item",
      };
    });

    // 9. inner-container-scroll (P0)
    await runCase("inner-container-scroll", "P0", "scroll", async () => {
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/inner-container-scroll`,
        prompt: "BENCH_inner-container-scroll",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", { viewportOnly: true });
          if (step === 1) {
            // Try scrolling the page/container down to bring bottom button into view
            return tool("scroll", { direction: "bottom" });
          }
          if (step === 2) return tool("page_snapshot", { viewportOnly: true });
          if (step === 3) {
            const btnIdx = findIdx(obs[2]?.data, (n) =>
              (n.name ?? "").includes("I Agree At Bottom"),
            );
            if (!btnIdx) return { content: "bottom-button-not-scrolled" };
            return tool("click_element", { idx: btnIdx });
          }
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("inner-container-scroll");
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed ? null : "Inner scrollable container was not scrolled to bottom",
      };
    });

    // 10. double-click-counter (P0)
    await runCase("double-click-counter", "P0", "click", async () => {
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/double-click-counter`,
        prompt: "BENCH_double-click-counter",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            const btnIdx =
              findIdx(obs[0]?.data, (n) => (n.name ?? "").includes("Double Click Me")) ?? 1;
            return tool("click_element", { idx: btnIdx, clickCount: 2 });
          }
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("double-click-counter");
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed ? null : "dblclick event did not fire",
      };
    });

    // 11. js-dialog-confirm (P0) — keep Playwright from auto-dismissing so Chrome holds dialog open
    await runCase("js-dialog-confirm", "P0", "dialog", async () => {
      let pendingPlaywrightDialog: { dismiss: () => Promise<void> } | null = null;
      const holdDialog = (dialog: { dismiss: () => Promise<void> }) => {
        pendingPlaywrightDialog = dialog;
      };
      extension.page.on("dialog", holdDialog);
      try {
        const r = await runScriptedCase({
          extension,
          controlPage,
          providerServer,
          url: `${server.origin}/bench/js-dialog-confirm`,
          prompt: "BENCH_js-dialog-confirm",
          timeoutMs: 5_000,
          onTimeout: async () => {
            if (pendingPlaywrightDialog) {
              const d = pendingPlaywrightDialog;
              pendingPlaywrightDialog = null;
              await d.dismiss().catch(() => {});
            }
          },
          responder: (step, obs) => {
            if (step === 0) return tool("page_snapshot", {});
            if (step === 1) {
              const btnIdx =
                findIdx(obs[0]?.data, (n) => (n.name ?? "").includes("Trigger Confirm")) ?? 1;
              return tool("click_element", { idx: btnIdx });
            }
            return { content: "done" };
          },
        });
        await new Promise((res) => setTimeout(res, 200));
        const passed = server.fixture.verify("js-dialog-confirm");
        return {
          passed,
          elapsedMs: r.elapsedMs,
          snapshotBytes: r.snapshotBytes,
          snapshotTokens: r.snapshotTokens,
          toolCalls: r.toolCalls,
          llmTurns: r.llmTurns,
          error: passed
            ? null
            : `JS confirm() dialog not handled (status=${r.finalStatus}, elapsed=${r.elapsedMs}ms)`,
        };
      } finally {
        extension.page.off("dialog", holdDialog);
        if (pendingPlaywrightDialog) {
          await (pendingPlaywrightDialog as { dismiss: () => Promise<void> })
            .dismiss()
            .catch(() => {});
        }
      }
    });

    // 12. bottom-modal-truncation (P0/P1)
    await runCase("bottom-modal-truncation", "P0", "perception", async () => {
      let hasPortalBtn = false;
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/bottom-modal-truncation`,
        prompt: "BENCH_bottom-modal-truncation",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            const btnIdx = findIdx(obs[0]?.data, (n) =>
              (n.name ?? "").includes("Confirm Portal Order"),
            );
            hasPortalBtn = btnIdx !== undefined;
            if (!btnIdx) return { content: "portal-button-truncated" };
            return tool("click_element", { idx: btnIdx });
          }
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("bottom-modal-truncation", {
        snapshotHasPortalButton: hasPortalBtn,
      });
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed
          ? null
          : `Bottom portal modal button truncated (snapshotBytes=${r.snapshotBytes})`,
        metrics: { hasPortalBtn },
      };
    });

    // 13. hidden-file-input (P0/P1)
    await runCase("hidden-file-input", "P0", "perception", async () => {
      let hasHiddenFile = false;
      let btnIdx = 2;
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/hidden-file-input`,
        prompt: "BENCH_hidden-file-input",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            const fileIdx = findIdx(obs[0]?.data, (n) => n.tag === "input" && n.type === "file");
            btnIdx = findIdx(obs[0]?.data, (n) => n.tag === "button") ?? 2;
            hasHiddenFile = fileIdx !== undefined;
            if (!fileIdx) return { content: "hidden-file-missing-from-snapshot" };
            return tool("upload_files", {
              idx: fileIdx,
              files: [{ name: "bench.txt", content: BENCH_UPLOAD_CONTENT }],
            });
          }
          if (step === 2) return tool("click_element", { idx: btnIdx });
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("hidden-file-input", {
        snapshotHasHiddenFile: hasHiddenFile,
      });
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed
          ? null
          : `Hidden <input type=file> missing from page_snapshot (hasHiddenFile=${hasHiddenFile})`,
        metrics: { hasHiddenFile },
      };
    });

    // 14. background-tab-click-latency (P0)
    await runCase("background-tab-click-latency", "P0", "background", async () => {
      let clickStartedAt = 0;
      let clickElapsedMs = 0;
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/background-tab-click-latency`,
        prompt: "BENCH_background-tab-click-latency",
        timeoutMs: 15_000,
        backgroundTab: true,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            const btnIdx =
              findIdx(obs[0]?.data, (n) => (n.name ?? "").includes("Background Click")) ?? 1;
            clickStartedAt = performance.now();
            return tool("click_element", { idx: btnIdx });
          }
          if (step === 2) {
            clickElapsedMs = Math.round(performance.now() - clickStartedAt);
            return { content: "done" };
          }
          return { content: "done" };
        },
      });
      await new Promise((res) => setTimeout(res, 250));
      const passed = server.fixture.verify("background-tab-click-latency", { clickElapsedMs });
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed ? null : `Background click failed or too slow (${clickElapsedMs}ms)`,
        metrics: { clickElapsedMs },
      };
    });

    // 15. spa-async-settle-and-diff (P1)
    await runCase("spa-async-settle-and-diff", "P1", "settle", async () => {
      let clickObs = "";
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/spa-async-settle-and-diff`,
        prompt: "BENCH_spa-async-settle-and-diff",
        timeoutMs: 12_000,
        responder: (step, obs) => {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) {
            const btnIdx =
              findIdx(obs[0]?.data, (n) => (n.name ?? "").includes("Load Dynamic")) ?? 1;
            return tool("click_element", { idx: btnIdx });
          }
          if (step === 2) {
            clickObs = obs[1]?.raw ?? "";
            return { content: "done" };
          }
          return { content: "done" };
        },
      });
      const passed = server.fixture.verify("spa-async-settle-and-diff", {
        clickObservation: clickObs,
      });
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed
          ? null
          : `Click observation lacked settled async DOM diff: ${clickObs.slice(0, 180)}`,
      };
    });

    // 16. virtual-scroll-read (P2) — verify read-only get_page_text does not move scroll,
    // then explicit scroll + get_page_text captures virtualized Row 68
    await runCase("virtual-scroll-read", "P2", "read", async () => {
      let pageText = "";
      let scrollMovedDuringRead = false;
      const r = await runScriptedCase({
        extension,
        controlPage,
        providerServer,
        url: `${server.origin}/bench/virtual-scroll-read`,
        prompt: "BENCH_virtual-scroll-read",
        timeoutMs: 15_000,
        responder: (step, obs) => {
          if (step === 0) return tool("get_page_text", { scope: "page", maxChars: 16_000 });
          if (step === 1) {
            // Read-only get_page_text must not auto-scroll to Row 68
            if ((obs[0]?.raw ?? "").includes("VSCROLL-TOKEN-6842")) {
              scrollMovedDuringRead = true;
            }
            return tool("scroll", { direction: "bottom" });
          }
          // Row 68/80 sits just above the very bottom viewport (rows 72..80), so scroll up one page
          if (step === 2) return tool("scroll", { direction: "up" });
          if (step === 3) return tool("get_page_text", { scope: "page", maxChars: 16_000 });
          if (step === 4) {
            pageText = obs[3]?.raw ?? "";
            return { content: "done" };
          }
          return { content: "done" };
        },
      });
      const passed =
        !scrollMovedDuringRead && server.fixture.verify("virtual-scroll-read", { pageText });
      return {
        passed,
        elapsedMs: r.elapsedMs,
        snapshotBytes: r.snapshotBytes,
        snapshotTokens: r.snapshotTokens,
        toolCalls: r.toolCalls,
        llmTurns: r.llmTurns,
        error: passed
          ? null
          : scrollMovedDuringRead
            ? "Read-only get_page_text unexpectedly scrolled virtual container"
            : "Virtual-scrolled item #68 (VSCROLL-TOKEN-6842) not captured after explicit scroll + get_page_text",
      };
    });
  } finally {
    await controlPage.close().catch(() => {});
    await server.close();
  }

  const buildMeta = readExtensionBuildMeta({ fallbackVersion: DUOFLOW_VERSION });
  const report = {
    schemaVersion: 1,
    suite: "browser-control-bench",
    generatedAt: new Date().toISOString(),
    gitSha: buildMeta.gitSha,
    buildId: buildMeta.buildId,
    extensionVersion: buildMeta.extensionVersion,
    model: null,
    summary: summarizeEvalCases(results),
    cases: results,
  };

  const outputPath = resolve(
    process.env.DUOFLOW_BENCH_OUTPUT ?? "test-results/browser-bench-latest.json",
  );
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log("\n=== DuoFlow Tier-1 Real-Chromium Browser-Control Benchmark ===");
  console.log(
    `Version: ${report.extensionVersion} (${report.gitSha}) | Pass: ${report.summary.passed}/${report.summary.total} (${((report.summary.passRate as number) * 100).toFixed(1)}%) | Median: ${report.summary.medianElapsedMs}ms | Output: ${outputPath}`,
  );
  for (const item of results) {
    console.log(
      `  [${item.passed ? "PASS" : "FAIL"}] ${item.id.padEnd(28)} (${item.phase}) ${String(item.elapsedMs).padStart(5)}ms | calls=${item.toolCalls}${item.snapshotTokens ? ` | snapTok=${item.snapshotTokens}` : ""}${item.error ? ` | ${item.error}` : ""}`,
    );
  }

  expect(results).toHaveLength(16);
  if (process.env.DUOFLOW_BENCH_STRICT === "1") {
    expect(report.summary.failed).toBe(0);
  }
});
