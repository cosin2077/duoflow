import { domainError, type PageTarget } from "@duoflow/contracts";

import { createRpcClient } from "../../../platform/messaging/client";
import { chromePageVerification } from "../../../platform/messaging/page-command-port";
import { KeyedRunLease } from "../../supervisor/run-lease";
import type { PageCommand } from "../types";
import type { CdpPageController } from "./controller";

type Modifier = "shift" | "ctrl" | "alt" | "meta";
type MouseButton = "left" | "right" | "middle";

interface ElementRect {
  viewportX: number;
  viewportY: number;
  width: number;
  height: number;
  disabled?: boolean;
  sensitive?: boolean;
  editable: boolean;
}

interface LayoutMetrics {
  visualViewport?: { pageX?: number; pageY?: number };
  layoutViewport?: { pageX?: number; pageY?: number };
}

interface TrustedInputResult {
  inputTrust: "trusted";
  eventTrust: "browser";
}

function modifiersValue(modifiers: readonly Modifier[]): number {
  return modifiers.reduce(
    (value, modifier) =>
      value | (modifier === "alt" ? 1 : modifier === "ctrl" ? 2 : modifier === "meta" ? 4 : 8),
    0,
  );
}

function buttonValue(button: MouseButton): "left" | "right" | "middle" {
  return button;
}

function contentClient(target: PageTarget) {
  return createRpcClient((request) =>
    chrome.tabs.sendMessage(target.tabId, request, { frameId: target.frameId }),
  );
}

function parseRect(value: unknown): ElementRect {
  if (!value || typeof value !== "object") {
    throw domainError("NOT_FOUND", "The page element bounds are unavailable");
  }
  const record = value as Record<string, unknown>;
  const fields = ["viewportX", "viewportY", "width", "height"];
  if (
    fields.some((field) => typeof record[field] !== "number" || !Number.isFinite(record[field]))
  ) {
    throw domainError("NOT_FOUND", "The page element bounds are invalid");
  }
  return {
    viewportX: record.viewportX as number,
    viewportY: record.viewportY as number,
    width: record.width as number,
    height: record.height as number,
    disabled: record.disabled === true,
    sensitive: record.sensitive === true,
    editable: record.editable === true,
  };
}

async function elementRect(
  target: PageTarget,
  index: number,
  revision?: number,
  pointerAction: "点击" | "输入" | "按键" = "点击",
): Promise<ElementRect> {
  await contentClient(target).call("page.execute", {
    documentId: target.documentId,
    command: { type: "scroll", index, ...(revision === undefined ? {} : { revision }) },
  });
  const result = await contentClient(target).call("page.execute", {
    documentId: target.documentId,
    command: {
      type: "getElementRect",
      index,
      pointerAction,
      ...(revision === undefined ? {} : { revision }),
    },
  });
  const rect = parseRect(result);
  if (rect.width <= 0 || rect.height <= 0) {
    throw domainError("NOT_FOUND", "The page element is not visible");
  }
  return rect;
}

function isStaleTargetError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "STALE_TARGET"
  );
}

async function resolveVerifiedRect(
  target: PageTarget,
  synthetic: (target: PageTarget, command: PageCommand) => Promise<unknown>,
  index: number,
  revision: number | undefined,
  kind: "click" | "input",
  pointerAction: "点击" | "输入",
  signal?: AbortSignal,
): Promise<ElementRect> {
  const attempt = async (): Promise<ElementRect> => {
    const rect = await elementRect(target, index, revision, pointerAction);
    assertWritable(rect, kind);
    await synthetic(target, {
      type: "verifyElementHit",
      index,
      x: rect.viewportX + rect.width / 2,
      y: rect.viewportY + rect.height / 2,
      ...(revision === undefined ? {} : { revision }),
    });
    return rect;
  };
  try {
    return await attempt();
  } catch (error) {
    if (!isStaleTargetError(error)) throw error;
    signal?.throwIfAborted();
    // Single settle retry handles transient Chrome debugger infobar / post-scroll layout shifts.
    await new Promise((resolve) => setTimeout(resolve, 120));
    signal?.throwIfAborted();
    return attempt();
  }
}

function assertWritable(rect: ElementRect, kind: "click" | "input"): void {
  if (rect.disabled) throw domainError("PERMISSION_DENIED", "The target is disabled");
  if (kind === "input" && rect.sensitive) {
    throw domainError("PERMISSION_DENIED", "Sensitive fields require direct user input");
  }
  if (kind === "input" && !rect.editable)
    throw domainError("PERMISSION_DENIED", "目标不是可编辑文本控件");
}

async function layoutOffset(lease: Awaited<ReturnType<CdpPageController["acquire"]>>): Promise<{
  pageX: number;
  pageY: number;
}> {
  const raw = (await lease.send("Page.getLayoutMetrics")) as LayoutMetrics;
  const viewport = raw.visualViewport ?? raw.layoutViewport;
  return {
    pageX: typeof viewport?.pageX === "number" ? viewport.pageX : 0,
    pageY: typeof viewport?.pageY === "number" ? viewport.pageY : 0,
  };
}

async function dispatchTrustedClick(
  lease: Awaited<ReturnType<CdpPageController["acquire"]>>,
  x: number,
  y: number,
  options: { button: MouseButton; clickCount: number; modifiers: Modifier[] },
  signal?: AbortSignal,
): Promise<TrustedInputResult> {
  const modifiers = modifiersValue(options.modifiers);
  const button = buttonValue(options.button);
  let committed = false;
  try {
    signal?.throwIfAborted();
    await lease.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none",
      modifiers,
    });
    signal?.throwIfAborted();
    committed = true;
    await lease.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button,
      buttons: button === "left" ? 1 : button === "middle" ? 4 : 2,
      clickCount: options.clickCount,
      modifiers,
    });
    await lease.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button,
      buttons: 0,
      clickCount: options.clickCount,
      modifiers,
    });
    signal?.throwIfAborted();
    return { inputTrust: "trusted", eventTrust: "browser" };
  } catch (error) {
    if (committed) {
      throw domainError(
        "UNCERTAIN_SIDE_EFFECT",
        "Trusted mouse input was partially submitted; do not replay automatically",
        true,
      );
    }
    throw error;
  }
}

const KEY_CODES: Record<string, { code: string; keyCode: number }> = {
  Enter: { code: "Enter", keyCode: 13 },
  Escape: { code: "Escape", keyCode: 27 },
  Tab: { code: "Tab", keyCode: 9 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  Space: { code: "Space", keyCode: 32 },
};

function keyDetails(key: string): { key: string; code: string; keyCode: number; text?: string } {
  const known = KEY_CODES[key === " " ? "Space" : key];
  if (known) return { key: key === "Space" ? " " : key, ...known };
  if (/^F(?:[1-9]|1[0-2])$/u.test(key)) {
    return { key, code: key, keyCode: 111 + Number(key.slice(1)) };
  }
  if (key.length === 1) {
    const upper = key.toUpperCase();
    return {
      key,
      code: /[A-Z]/u.test(upper) ? `Key${upper}` : /\d/u.test(key) ? `Digit${key}` : "",
      keyCode: upper.charCodeAt(0),
      text: key,
    };
  }
  return { key, code: "", keyCode: 0 };
}

async function dispatchTrustedKey(
  lease: Awaited<ReturnType<CdpPageController["acquire"]>>,
  key: string,
  modifiersList: Modifier[],
  commands: readonly string[] = [],
  signal?: AbortSignal,
): Promise<TrustedInputResult> {
  const details = keyDetails(key);
  const modifiers = modifiersValue(modifiersList);
  let committed = false;
  try {
    signal?.throwIfAborted();
    committed = true;
    await lease.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: details.key,
      code: details.code,
      windowsVirtualKeyCode: details.keyCode,
      nativeVirtualKeyCode: details.keyCode,
      modifiers,
      ...(commands.length
        ? { commands: [...commands] }
        : details.text === undefined
          ? {}
          : { text: details.text }),
    });
    await lease.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: details.key,
      code: details.code,
      windowsVirtualKeyCode: details.keyCode,
      nativeVirtualKeyCode: details.keyCode,
      modifiers,
    });
    signal?.throwIfAborted();
    return { inputTrust: "trusted", eventTrust: "browser" };
  } catch (error) {
    if (committed) {
      throw domainError(
        "UNCERTAIN_SIDE_EFFECT",
        "Trusted keyboard input was partially submitted; do not replay automatically",
        true,
      );
    }
    throw error;
  }
}

function coordinateInput(
  command: Extract<PageCommand, { type: "clickAt" }>,
  pageX: number,
  pageY: number,
): { x: number; y: number } {
  const documentX =
    command.space === "viewport"
      ? command.x + pageX
      : command.space === "element"
        ? (command.originX ?? 0) + command.x
        : command.x;
  const documentY =
    command.space === "viewport"
      ? command.y + pageY
      : command.space === "element"
        ? (command.originY ?? 0) + command.y
        : command.y;
  return { x: documentX - pageX, y: documentY - pageY };
}

export function createTrustedPageCommandSender(
  cdp: CdpPageController,
): (target: PageTarget, command: PageCommand, signal?: AbortSignal) => Promise<unknown> {
  const inputQueue = new KeyedRunLease<number>();
  const synthetic = (target: PageTarget, command: PageCommand) =>
    contentClient(target).call("page.execute", { documentId: target.documentId, command });
  const sendPointerCue = async (
    target: PageTarget,
    command: Extract<PageCommand, { type: "pointerCue" }>,
    signal?: AbortSignal,
  ) => {
    signal?.throwIfAborted();
    try {
      await synthetic(target, command);
    } catch {
      /* Visual pointer feedback must never block trusted input. */
    }
    signal?.throwIfAborted();
  };

  const execute = async (target: PageTarget, command: PageCommand, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (command.type === "verifyCode" || command.type === "scrollVerification")
      return chromePageVerification(target, command, signal);
    if (
      command.type !== "click" &&
      command.type !== "clickAt" &&
      command.type !== "input" &&
      command.type !== "pressKey"
    ) {
      return synthetic(target, command);
    }
    if (target.frameId !== 0) {
      if (command.type !== "clickAt") {
        // Indexed actions stay inside the registered frame; their events are synthetic.
        // Never convert frame-relative coordinates into top-level CDP input.
        const result = await synthetic(target, command);
        return {
          ...(typeof result === "object" && result !== null ? result : { result }),
          inputTrust: "synthetic",
          eventTrust: "untrusted",
        };
      }
      throw domainError(
        "UNSUPPORTED_PAGE",
        "Trusted CDP input is limited to the top-level document; use frame-safe page actions",
      );
    }
    const lease = await cdp.acquire(target.tabId);
    try {
      if (command.type === "click") {
        const rect = await resolveVerifiedRect(
          target,
          synthetic,
          command.index,
          command.revision,
          "click",
          "点击",
          signal,
        );
        await sendPointerCue(
          target,
          {
            type: "pointerCue",
            index: command.index,
            ...(command.revision === undefined ? {} : { revision: command.revision }),
            action: "点击",
            pulse: true,
            dwell: true,
          },
          signal,
        );
        const result = await dispatchTrustedClick(
          lease,
          rect.viewportX + rect.width / 2,
          rect.viewportY + rect.height / 2,
          {
            button: command.button ?? "left",
            clickCount: command.clickCount ?? 1,
            modifiers: command.modifiers ?? [],
          },
          signal,
        );
        return { clicked: true, verified: "trusted-input-submitted", ...result };
      }
      if (command.type === "clickAt") {
        if ((command.modifiers ?? []).length > 0) {
          throw domainError(
            "UNSUPPORTED_PAGE",
            "Trusted coordinate clicks with modifiers are not supported; use an element click or unmodified coordinates",
          );
        }
        const resolution = await synthetic(target, {
          type: "resolveClickAt",
          x: command.x,
          y: command.y,
          space: command.space,
          ...(command.originX === undefined ? {} : { originX: command.originX }),
          ...(command.originY === undefined ? {} : { originY: command.originY }),
          ...(command.expectedTargetToken === undefined
            ? {}
            : { expectedTargetToken: command.expectedTargetToken }),
        });
        const offset = await layoutOffset(lease);
        const coordinates = coordinateInput(command, offset.pageX, offset.pageY);
        await sendPointerCue(
          target,
          {
            type: "pointerCue",
            x: coordinates.x,
            y: coordinates.y,
            action: "点击",
            pulse: true,
            dwell: true,
          },
          signal,
        );
        const result = await dispatchTrustedClick(
          lease,
          coordinates.x,
          coordinates.y,
          {
            button: command.button ?? "left",
            clickCount: command.clickCount ?? 1,
            modifiers: command.modifiers ?? [],
          },
          signal,
        );
        return {
          clicked: true,
          verified: "trusted-input-submitted",
          ...(resolution && typeof resolution === "object" ? resolution : {}),
          coordinates,
          ...result,
        };
      }
      if (command.type === "input") {
        const rect = await resolveVerifiedRect(
          target,
          synthetic,
          command.index,
          command.revision,
          "input",
          "输入",
          signal,
        );
        await sendPointerCue(
          target,
          {
            type: "pointerCue",
            index: command.index,
            ...(command.revision === undefined ? {} : { revision: command.revision }),
            action: "输入",
            pulse: true,
            dwell: true,
          },
          signal,
        );
        await dispatchTrustedClick(
          lease,
          rect.viewportX + rect.width / 2,
          rect.viewportY + rect.height / 2,
          {
            button: "left",
            clickCount: 1,
            modifiers: [],
          },
          signal,
        );
        const verifyFocus = async () => {
          const result = await synthetic(target, {
            type: "verifyElementFocus",
            index: command.index,
            ...(command.revision === undefined ? {} : { revision: command.revision }),
            ...(command.allowSensitive === undefined
              ? {}
              : { allowSensitive: command.allowSensitive }),
          });
          if (
            !result ||
            typeof result !== "object" ||
            !("verified" in result) ||
            result.verified !== true
          )
            throw domainError("STALE_TARGET", "无法确认输入焦点，请重新读取页面");
        };
        await verifyFocus();
        await dispatchTrustedKey(lease, "a", ["ctrl"], ["selectAll"], signal);
        await verifyFocus();
        signal?.throwIfAborted();
        try {
          await lease.send("Input.insertText", { text: command.value });
        } catch {
          throw domainError("UNCERTAIN_SIDE_EFFECT", "文字输入回执未确认，禁止自动重放", true);
        }
        return { input: true, inputTrust: "trusted", eventTrust: "browser" };
      }
      const keyCombo = command.modifiers?.length
        ? `${command.modifiers.map((mod) => mod.toUpperCase()).join("+")}+${command.key}`
        : command.key;
      const keyLabel = `⌨ ${keyCombo}`;
      if (command.index !== undefined) {
        const rect = await elementRect(target, command.index, command.revision);
        assertWritable(rect, "click");
        await synthetic(target, {
          type: "verifyElementHit",
          index: command.index,
          x: rect.viewportX + rect.width / 2,
          y: rect.viewportY + rect.height / 2,
          ...(command.revision === undefined ? {} : { revision: command.revision }),
        });
        await sendPointerCue(
          target,
          {
            type: "pointerCue",
            index: command.index,
            ...(command.revision === undefined ? {} : { revision: command.revision }),
            action: keyLabel,
            pulse: true,
            dwell: true,
          },
          signal,
        );
        await dispatchTrustedClick(
          lease,
          rect.viewportX + rect.width / 2,
          rect.viewportY + rect.height / 2,
          {
            button: "left",
            clickCount: 1,
            modifiers: [],
          },
          signal,
        );
      } else {
        await sendPointerCue(
          target,
          {
            type: "pointerCue",
            action: keyLabel,
            pulse: true,
            dwell: true,
          },
          signal,
        );
      }
      const result = await dispatchTrustedKey(
        lease,
        command.key,
        command.modifiers ?? [],
        [],
        signal,
      );
      return { pressed: command.key, ...result };
    } finally {
      lease.release();
    }
  };
  return (target, command, signal) =>
    ["click", "clickAt", "input", "pressKey"].includes(command.type)
      ? inputQueue.run(target.tabId, () => execute(target, command, signal))
      : execute(target, command, signal);
}
