import {
  CanonicalMessageSchema,
  createId,
  SettingsSnapshotSchema,
  type ToolDefinition,
} from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import type {
  CdpDebuggerAdapter,
  CdpDebuggerEventListener,
  CdpDetachListener,
  CdpTarget,
} from "../page-control/cdp/client";
import { CdpPageController } from "../page-control/cdp/controller";
import {
  createTrustedPageCommandSender,
  parseKeyChordToken,
} from "../page-control/cdp/trusted-input";
import {
  CANVAS_WORKSPACE_RUNTIME_SYSTEM_NOTE,
  filterToolsForCanvasWorkspace,
  hasCanvasWorkspaceSignal,
  isCanvasWorkspaceActive,
  isCanvasWorkspaceUrl,
} from "./canvas-workspace";
import { selectEpochRetainedImageIndices } from "./providers";
import { buildAgentRuntimeCustomization } from "./runtime-customization";

function fakeTool(name: string): ToolDefinition {
  return {
    name,
    description: `Tool ${name}`,
    parameters: { type: "object", properties: {} },
    capability: {
      scope: "page",
      effect: "read",
      risk: "low",
      executor: "cdp",
      replay: "safe",
      permissions: [],
    },
    runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
  };
}

class MockDebugger implements CdpDebuggerAdapter {
  readonly commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
  private readonly detachListeners = new Set<CdpDetachListener>();
  private readonly eventListeners = new Set<CdpDebuggerEventListener>();

  async attach(_target: CdpTarget): Promise<void> {}
  async detach(_target: CdpTarget): Promise<void> {}
  async sendCommand(
    _target: CdpTarget,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    this.commands.push({ method, ...(params === undefined ? {} : { params }) });
    if (method === "Page.getLayoutMetrics") {
      return {
        cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 1600, clientHeight: 900 },
      };
    }
    return {};
  }
  addDetachListener(listener: CdpDetachListener): void {
    this.detachListeners.add(listener);
  }
  removeDetachListener(listener: CdpDetachListener): void {
    this.detachListeners.delete(listener);
  }
  addEventListener(listener: CdpDebuggerEventListener): void {
    this.eventListeners.add(listener);
  }
  removeEventListener(listener: CdpDebuggerEventListener): void {
    this.eventListeners.delete(listener);
  }
}

describe("canvas-workspace detection and prompt/tool slimming", () => {
  it("identifies known canvas and office editor URLs without flagging normal sites", () => {
    expect(isCanvasWorkspaceUrl("http://127.0.0.1:18081/task/excel-strongroom")).toBe(true);
    expect(
      isCanvasWorkspaceUrl(
        "http://127.0.0.1:18080/9.0.0/web-apps/apps/spreadsheeteditor/main/index.html",
      ),
    ).toBe(true);
    expect(isCanvasWorkspaceUrl("https://docs.google.com/spreadsheets/d/abc123/edit")).toBe(true);
    expect(isCanvasWorkspaceUrl("https://www.figma.com/design/abc/File")).toBe(true);
    expect(isCanvasWorkspaceUrl("https://excalidraw.com/")).toBe(true);
    expect(isCanvasWorkspaceUrl("https://github.com/openai/openai-node")).toBe(false);
    expect(isCanvasWorkspaceUrl("https://news.ycombinator.com/")).toBe(false);
  });

  it("detects canvas workspaces dynamically from zero-SoM grid screenshot observations", () => {
    const convId = createId("conversation");
    const shotMsg = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: convId,
      role: "tool",
      content:
        "截图已保存为高清产物 art_1\ncoord_scale=1; coord_space=viewport; som_marks=0/0; grid=0.1",
      createdAt: 1,
      updatedAt: 1,
    });
    expect(hasCanvasWorkspaceSignal([shotMsg])).toBe(true);
    expect(isCanvasWorkspaceActive("https://internal.corp/custom-sheet", [shotMsg])).toBe(true);
  });

  it("filters out distracting DOM/network/deferred-discovery tools while keeping CDP and custom tools", () => {
    const tools = [
      "cdp_batch_actions",
      "take_screenshot",
      "send_keys",
      "click_at",
      "switch_tab",
      "network_log",
      "page_batch_actions",
      "search_tools",
      "call_tool",
      "create_ui",
      "page_source_overlay_apply",
      "custom_site_helper",
    ].map(fakeTool);

    const filtered = filterToolsForCanvasWorkspace(
      tools,
      new Set(["custom_site_helper", "page_source_overlay_apply", "create_ui"]),
    );
    const names = filtered.map((t) => t.name);

    expect(names).toEqual([
      "cdp_batch_actions",
      "take_screenshot",
      "send_keys",
      "click_at",
      "switch_tab",
      "custom_site_helper",
    ]);
  });

  it("produces a lean canvas-focused system prompt for editor URLs and keeps normal sites intact", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: { enhancedControl: { enabled: true, acknowledgedAt: 1 } },
    });

    const canvasPrompt = buildAgentRuntimeCustomization(
      settings,
      "https://docs.google.com/spreadsheets/d/demo/edit",
      new Set(),
    ).systemPrompt;
    const normalPrompt = buildAgentRuntimeCustomization(
      settings,
      "https://example.com/articles",
      new Set(),
    ).systemPrompt;

    expect(canvasPrompt).toContain(CANVAS_WORKSPACE_RUNTIME_SYSTEM_NOTE);
    expect(canvasPrompt).not.toContain("Network-First");
    expect(canvasPrompt.length).toBeLessThan(normalPrompt.length * 0.6);
    expect(normalPrompt).toContain("Network-First");
  });
});

describe("hysteresis screenshot pruning (KV prompt cache stability)", () => {
  it("keeps cutoff identical across 7 consecutive screenshot additions after high-water and applies byte hysteresis", () => {
    const sizes12 = Array.from({ length: 12 }, () => 10_000);
    expect([...selectEpochRetainedImageIndices(sizes12)].sort((a, b) => a - b)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);

    // Count 13 crosses highWater=12 -> drops oldest down to lowWater=6 (cutoff=7).
    // Counts 13..19 all share cutoff = 7 (zero prefix mutation across 7 consecutive turns).
    for (let n = 13; n <= 19; n += 1) {
      const retained = [
        ...selectEpochRetainedImageIndices(Array.from({ length: n }, () => 10_000)),
      ].sort((a, b) => a - b);
      expect(retained[0]).toBe(7);
      expect(retained[retained.length - 1]).toBe(n - 1);
    }

    // Count 20 crosses highWater=12 again -> drops oldest down to lowWater=6 (cutoff=14).
    for (let n = 20; n <= 26; n += 1) {
      const retained = [
        ...selectEpochRetainedImageIndices(Array.from({ length: n }, () => 10_000)),
      ].sort((a, b) => a - b);
      expect(retained[0]).toBe(14);
      expect(retained[retained.length - 1]).toBe(n - 1);
    }

    // Byte hysteresis: 300B x 3 = 900B <= 1000B -> keep all; 4th -> 1200B > 1000B -> prune to <= 500B ({3});
    // 5th & 6th stay <= 1000B with cutoff=3 untouched.
    const opts = { highWater: 12, lowWater: 6, maxBytes: 1_000, lowWaterBytes: 500 };
    expect([...selectEpochRetainedImageIndices([300, 300, 300], opts)]).toEqual([0, 1, 2]);
    expect([...selectEpochRetainedImageIndices([300, 300, 300, 300], opts)]).toEqual([3]);
    expect([...selectEpochRetainedImageIndices([300, 300, 300, 300, 300], opts)]).toEqual([3, 4]);
    expect([...selectEpochRetainedImageIndices([300, 300, 300, 300, 300, 300], opts)]).toEqual([
      3, 4, 5,
    ]);
  });
});

describe("CDP sendKeys, horizontal scroll, and cdpBatch", () => {
  it("parses chords, special keys, and distinguishes literal text", () => {
    expect(parseKeyChordToken("Control+a")).toEqual({ key: "a", modifiers: ["ctrl"] });
    expect(parseKeyChordToken("Ctrl+Shift+Z")).toEqual({
      key: "Z",
      modifiers: ["ctrl", "shift"],
    });
    expect(parseKeyChordToken("BackSpace")).toEqual({ key: "Backspace", modifiers: [] });
    expect(parseKeyChordToken("PageDown")).toEqual({ key: "PageDown", modifiers: [] });
    expect(parseKeyChordToken("F2")).toEqual({ key: "F2", modifiers: [] });
    expect(parseKeyChordToken("1+2")).toBeUndefined();
    expect(parseKeyChordToken("Item 1: piece")).toBeUndefined();
  });

  it("executes cdpBatch with two-cycle double-click, sendKeys newline/tab splitting, and horizontal wheel scroll", async () => {
    const adapter = new MockDebugger();
    const controller = new CdpPageController(adapter, 60_000);
    const send = createTrustedPageCommandSender(controller);
    const target = {
      tabId: 42,
      frameId: 0,
      documentId: "doc-42",
      url: "http://127.0.0.1:18081/task/demo",
    };
    try {
      const result = await send(target, {
        type: "cdpBatch",
        settleMs: 0,
        steps: [
          { action: "click", x: 0.5, y: 0.5, space: "normalized", button: "left", clickCount: 2 },
          { action: "sendKeys", keys: ["Control+a", "7D\t2049\n"], clearFirst: false },
          { action: "scroll", direction: "right", amount: 300, space: "normalized" },
          { action: "wait", ms: 0 },
        ],
      });

      expect(result).toMatchObject({ executed: 4, inputTrust: "trusted", eventTrust: "browser" });

      // Double-click must emit clickCount=1 press/release AND clickCount=2 press/release
      const presses = adapter.commands.filter(
        (c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mousePressed",
      );
      expect(presses.map((p) => p.params?.clickCount)).toEqual([1, 2]);
      expect(presses[0]?.params?.x).toBe(800);
      expect(presses[0]?.params?.y).toBe(450);

      // sendKeys must emit selectAll chord, insertText "7D", Tab, insertText "2049", Enter
      const inserted = adapter.commands
        .filter((c) => c.method === "Input.insertText")
        .map((c) => c.params?.text);
      expect(inserted).toEqual(["7D", "2049"]);
      const keyDowns = adapter.commands
        .filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.type === "keyDown")
        .map((c) => c.params?.key);
      expect(keyDowns).toEqual(["a", "Tab", "Enter"]);

      // Horizontal scroll must emit mouseWheel with positive deltaX
      const wheel = adapter.commands.find(
        (c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mouseWheel",
      );
      expect(wheel?.params).toMatchObject({ deltaX: 300, deltaY: 0 });
    } finally {
      controller.dispose();
    }
  });
});
