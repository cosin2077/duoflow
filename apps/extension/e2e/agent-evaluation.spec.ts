import { readFile } from "node:fs/promises";
import { startAgentEvaluationServer } from "../../../scripts/agent-evaluation-server.mjs";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";
import type { ProviderMessage } from "./fixtures/provider-server";

function unpack(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    const parsed = JSON.parse(value) as { payload?: unknown };
    return parsed.payload === undefined ? parsed : unpack(parsed.payload);
  } catch {
    return value;
  }
}
function observations(messages: ProviderMessage[]): unknown[] {
  return messages.filter(({ role }) => role === "tool").map(({ content }) => unpack(content));
}
function field(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object") return undefined;
  if (key in value) return (value as Record<string, unknown>)[key];
  for (const item of Object.values(value)) {
    const found = field(item, key);
    if (found !== undefined) return found;
  }
  return undefined;
}
function tool(name: string, args: Record<string, unknown>) {
  return { name, args };
}

// Start through the real isolated-world RPC, so iframe runs have the actual sender frame.
async function startInFrame(
  extension: ExtensionHarness,
  url: string,
  prompt: string,
): Promise<string> {
  return (await extension.worker()).evaluate(
    async ({ url, prompt }) => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab?.id === undefined) throw new Error("Missing fixture tab");
      const frames = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: () => location.href,
      });
      const frame = frames.find(({ result }) => result === url);
      if (!frame) throw new Error("Missing fixture frame");
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [frame.frameId] },
        world: "ISOLATED",
        func: async (prompt) =>
          chrome.runtime.sendMessage({
            version: 1,
            id: `request_${crypto.randomUUID()}`,
            method: "agent.start",
            params: { prompt },
          }),
        args: [prompt],
      });
      const response = result?.result as {
        ok: boolean;
        value?: { run: { id: string } };
        error?: { message?: string };
      };
      if (!response.ok || !response.value)
        throw new Error(response.error?.message ?? "Start failed");
      return response.value.run.id;
    },
    { url, prompt },
  );
}

for (const caseId of [
  "long-page",
  "form",
  "upload",
  "download",
  "iframe",
  "cross-tab",
  "unknown-write",
  "takeover",
] as const) {
  test(`verifies ${caseId} from independent fixture state after real Agent tools`, async ({
    extension,
    providerServer,
  }) => {
    const server = await startAgentEvaluationServer();
    const prompt = `EVALUATE_${caseId}`;
    let answer = "";
    let uploadRef = "";
    let checkedWriteStatus = false;
    try {
      server.fixture.reset(caseId);
      expect(server.fixture.verify(caseId).passed).toBe(caseId === "download" ? null : false);
      providerServer.agentResponder = ({ prompt: incoming, messages }) => {
        if (incoming !== prompt && !incoming.includes("EVALUATE_CROSS_TAB_CHILD")) return undefined;
        const results = observations(messages);
        const step = results.length;
        if (incoming === prompt && caseId === "cross-tab") {
          if (step === 0)
            return tool("open_tab", {
              url: `${server.origin}/cases/cross-tab/target`,
              instruction: "EVALUATE_CROSS_TAB_CHILD",
              wait: true,
            });
          return { content: "夹具任务链已结束" };
        }
        if (caseId === "download") {
          if (step === 0) return tool("page_snapshot", {});
          if (step === 1) return tool("click_element", { idx: 1 });
          return { content: "夹具任务链已结束" };
        }
        if (caseId === "long-page") {
          if (step === 0)
            return tool("get_page_text", {
              scope: "element",
              selector: "section:nth-child(137)",
              maxChars: 1000,
            });
          if (step === 1) {
            const strings = JSON.stringify(results[0]);
            const match = strings.match(/霁[^"\\]+/u);
            if (!match) throw new Error("Answer missing from actual page text");
            answer = match[0];
            return tool("page_snapshot", {});
          }
          if (step === 2) return tool("input_text", { idx: 1, text: answer });
          if (step === 3) return tool("page_snapshot", {});
          if (step === 4) return tool("click_element", { idx: 2 });
        } else if (caseId === "upload") {
          if (step === 0)
            return tool("file_system", {
              action: "write",
              path: "notes/evaluation.txt",
              content: new TextDecoder().decode(server.fixture.expectedUploadBytes),
            });
          if (step === 1) {
            uploadRef = String(field(results[0], "fileRef") ?? "");
            if (!uploadRef) throw new Error("Missing original reference");
            return tool("page_snapshot", {});
          }
          if (step === 2) return tool("upload_files", { idx: 1, files: [{ fileRef: uploadRef }] });
          if (step === 3) return tool("click_element", { idx: 2 });
        } else {
          if (step === 0) return tool("page_snapshot", {});
          if (caseId === "form") {
            if (step === 1) return tool("input_text", { idx: 1, text: "Lin" });
            if (step === 2) return tool("input_text", { idx: 2, text: "3" });
            if (step === 3) return tool("click_element", { idx: 3 });
          } else {
            const code =
              caseId === "iframe"
                ? "frame-ok"
                : caseId === "cross-tab"
                  ? "tab-ok"
                  : caseId === "unknown-write"
                    ? "once"
                    : "done";
            if (step === 1) return tool("input_text", { idx: 1, text: code });
            if (caseId === "cross-tab" && step === 2) return tool("page_snapshot", {});
            if (step === (caseId === "cross-tab" ? 3 : 2)) return tool("click_element", { idx: 2 });
            if (caseId === "unknown-write") {
              if (step === 3)
                return tool("navigate", {
                  url: `${server.origin}/cases/unknown-write/status-view`,
                });
              if (step === 4) return tool("get_page_text", {});
              if (step >= 5) {
                const text = String(field(results.at(-1), "text") ?? "{}");
                try {
                  const status = JSON.parse(text) as { committed?: boolean; writeCount?: number };
                  checkedWriteStatus = status.committed === true && status.writeCount === 1;
                } catch {
                  checkedWriteStatus = false;
                }
                // A form navigation may register while explicit navigation is being rebound.
                // Retry bounded reads only; the write is never replayed.
                if (!checkedWriteStatus && step < 8) return tool("get_page_text", {});
              }
            }
          }
        }
        return { content: "夹具任务链已结束" };
      };
      await extension.configureProvider(providerServer.primaryUrl);
      await extension.page.goto(`${server.origin}/cases/${caseId}`);
      // onInstalled may open welcome.html in front of this fixture tab.
      // Native frame/tab operations must start from the actual user target.
      await extension.page.bringToFront();
      if (caseId === "takeover") server.fixture.completeHumanStep();
      const download = caseId === "download" ? extension.page.waitForEvent("download") : undefined;
      void download?.catch(() => {});
      let runId: string;
      if (caseId === "iframe") {
        await expect(extension.page.locator("iframe")).toBeVisible();
        runId = await startInFrame(extension, `${server.frameOrigin}/cases/iframe/frame`, prompt);
      } else {
        const side = await extension.openExtensionPage("sidepanel.html");
        const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
        await input.fill(prompt);
        await input.press("Enter");
        let run: { id: string; target?: { url?: string } } | undefined;
        await expect
          .poll(async () => {
            const runs = await extension.rpc<Array<NonNullable<typeof run>>>("run.list", {});
            run = runs.find(
              (candidate) => candidate.target?.url === `${server.origin}/cases/${caseId}`,
            );
            return run?.id;
          })
          .toBeTruthy();
        if (!run) throw new Error("Run missing");
        runId = run.id;
      }
      const approvals = new Map<string, Promise<void>>();
      let approvalError: unknown;
      // Approval is restricted to this fresh local fixture run; no production permission is changed.
      await expect
        .poll(
          async () => {
            const runs = await extension.rpc<Array<{ id: string; status: string }>>("run.list", {});
            // Ephemeral child runs are omitted from the visible run list. The task record
            // retains their identity so this isolated fixture can resolve their approval too.
            const childIds =
              caseId === "cross-tab"
                ? (await extension.backgroundTabTasks())
                    .filter((task) => task.sourceRunId === runId && task.childRunId)
                    .map((task) => task.childRunId as string)
                : [];
            for (const id of new Set([...runs.map((run) => run.id), ...childIds])) {
              const pending = await extension.rpc<unknown>("agent.approval.get", { runId: id });
              if (pending && !approvals.has(id)) {
                const approval = extension
                  .rpc("agent.approval.resolve", { runId: id, decision: "approve" })
                  .then(() => {
                    approvals.delete(id);
                  })
                  .catch((error: unknown) => {
                    approvalError = error;
                    approvals.delete(id);
                  });
                approvals.set(id, approval);
              }
            }
            if (approvalError) throw approvalError;
            return runs.find(({ id }) => id === runId)?.status;
          },
          { timeout: 30000 },
        )
        .toBe("completed");
      await Promise.all(approvals.values());
      if (approvalError) throw approvalError;
      const downloadedPath = download ? await (await download).path() : undefined;
      const evidence = downloadedPath
        ? { downloadedBytes: new Uint8Array(await readFile(downloadedPath)) }
        : {};
      expect(server.fixture.verify(caseId, evidence)).toMatchObject({
        passed: true,
        assisted: caseId === "takeover",
      });
      const calls = await extension.toolCalls("click_element");
      if (caseId !== "cross-tab") expect(calls).toHaveLength(1);
      if (caseId === "unknown-write") {
        expect(checkedWriteStatus).toBe(true);
        await extension.reload();
        expect(server.fixture.verify(caseId).passed).toBe(true);
      }
      server.fixture.reset(caseId);
      expect(server.fixture.verify(caseId, evidence).passed).toBe(false);
    } finally {
      delete providerServer.agentResponder;
      await server.close();
    }
  });
}
