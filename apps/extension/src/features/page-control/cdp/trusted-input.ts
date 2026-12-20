import { domainError, type PageTarget } from "@duoflow/contracts";

import { createRpcClient } from "../../../platform/messaging/client";
import { chromePageVerification } from "../../../platform/messaging/page-command-port";
import { KeyedRunLease } from "../../supervisor/run-lease";
import type { PageCommand } from "../types";
import type { CdpLease, CdpPageController } from "./controller";

type Modifier = "shift" | "ctrl" | "alt" | "meta";
type MouseButton = "left" | "right" | "middle";

interface ElementRect {
  viewportX: number;
  viewportY: number;
  width: number;
  height: number;
  hitX?: number;
  hitY?: number;
  disabled?: boolean;
  readOnly?: boolean;
  sensitive?: boolean;
  editable: boolean;
  constrainedInput?: boolean;
  combobox?: boolean;
  backgroundTab?: boolean;
  inViewport?: boolean;
}

function hitPointForRect(rect: ElementRect): { x: number; y: number } {
  return {
    x: rect.hitX ?? rect.viewportX + rect.width / 2,
    y: rect.hitY ?? rect.viewportY + rect.height / 2,
  };
}

interface LayoutMetrics {
  cssVisualViewport?: {
    pageX?: number;
    pageY?: number;
    clientWidth?: number;
    clientHeight?: number;
  };
  visualViewport?: {
    pageX?: number;
    pageY?: number;
    clientWidth?: number;
    clientHeight?: number;
  };
  layoutViewport?: {
    pageX?: number;
    pageY?: number;
    clientWidth?: number;
    clientHeight?: number;
  };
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
    ...(typeof record.hitX === "number" && Number.isFinite(record.hitX)
      ? { hitX: record.hitX }
      : {}),
    ...(typeof record.hitY === "number" && Number.isFinite(record.hitY)
      ? { hitY: record.hitY }
      : {}),
    disabled: record.disabled === true,
    readOnly: record.readOnly === true,
    sensitive: record.sensitive === true,
    editable: record.editable === true,
    constrainedInput: record.constrainedInput === true,
    combobox: record.combobox === true,
    backgroundTab: record.backgroundTab === true,
    inViewport: record.inViewport === true,
  };
}

async function elementRect(
  target: PageTarget,
  index: number,
  revision?: number,
  pointerAction?: "点击" | "输入" | "按键" | "悬停",
): Promise<ElementRect> {
  const readRect = async () =>
    contentClient(target).call("page.execute", {
      documentId: target.documentId,
      command: {
        type: "getElementRect",
        index,
        ...(pointerAction === undefined ? {} : { pointerAction }),
        ...(revision === undefined ? {} : { revision }),
      },
    });
  let rect: ElementRect | undefined;
  try {
    const initial = parseRect(await readRect());
    if (initial.inViewport && initial.width > 0 && initial.height > 0) {
      return initial;
    }
    rect = initial;
  } catch {
    // Element may be offscreen or zero-sized before scrollIntoView; fall through to scroll.
  }
  await contentClient(target).call("page.execute", {
    documentId: target.documentId,
    command: { type: "scroll", index, ...(revision === undefined ? {} : { revision }) },
  });
  rect = parseRect(await readRect());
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
  pointerAction: "点击" | "输入" | "悬停" | undefined,
  signal?: AbortSignal,
  allowSensitive?: boolean,
): Promise<ElementRect> {
  const attempt = async (dismissActiveInput = false): Promise<ElementRect> => {
    const rect = await elementRect(target, index, revision, pointerAction);
    assertWritable(rect, kind, allowSensitive);
    const point = hitPointForRect(rect);
    await synthetic(target, {
      type: "verifyElementHit",
      index,
      x: point.x,
      y: point.y,
      ...(revision === undefined ? {} : { revision }),
      ...(dismissActiveInput ? { dismissActiveInput: true } : {}),
    });
    return rect;
  };
  try {
    return await attempt(false);
  } catch (error) {
    if (!isStaleTargetError(error)) throw error;
    signal?.throwIfAborted();
    // Single settle retry handles transient Chrome debugger infobar / post-scroll layout shifts
    // and dismisses non-modal field autocomplete popups left open by a previous input.
    await new Promise((resolve) => setTimeout(resolve, 120));
    signal?.throwIfAborted();
    return attempt(kind === "input");
  }
}

function assertWritable(
  rect: ElementRect,
  kind: "click" | "input",
  allowSensitive?: boolean,
): void {
  if (rect.disabled) throw domainError("PERMISSION_DENIED", "The target is disabled");
  if (kind === "input" && rect.readOnly) {
    throw domainError(
      "PERMISSION_DENIED",
      "目标为只读控件，无法直接输入文字；如需打开日期选择器或下拉弹窗请使用 click_element",
    );
  }
  if (kind === "input" && rect.sensitive && allowSensitive !== true) {
    throw domainError("PERMISSION_DENIED", "Sensitive fields require direct user input");
  }
  if (kind === "input" && !rect.editable && !rect.combobox && !rect.constrainedInput)
    throw domainError("PERMISSION_DENIED", "目标不是可编辑文本控件");
}

async function layoutOffset(
  lease: Awaited<ReturnType<CdpPageController["acquire"]>>,
  tabId?: number,
): Promise<{
  pageX: number;
  pageY: number;
  viewportWidth?: number;
  viewportHeight?: number;
}> {
  const raw = (await lease.send("Page.getLayoutMetrics")) as LayoutMetrics;
  const viewport = raw.cssVisualViewport ?? raw.visualViewport ?? raw.layoutViewport;
  let viewportWidth =
    typeof viewport?.clientWidth === "number" && viewport.clientWidth > 0
      ? viewport.clientWidth
      : undefined;
  let viewportHeight =
    typeof viewport?.clientHeight === "number" && viewport.clientHeight > 0
      ? viewport.clientHeight
      : undefined;
  if (
    tabId !== undefined &&
    typeof chrome !== "undefined" &&
    typeof chrome.tabs?.get === "function"
  ) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (typeof tab?.width === "number" && tab.width > 0) viewportWidth = tab.width;
      if (typeof tab?.height === "number" && tab.height > 0) viewportHeight = tab.height;
    } catch {
      /* Fall back to Page.getLayoutMetrics when chrome.tabs.get is unavailable. */
    }
  }
  return {
    pageX: typeof viewport?.pageX === "number" ? viewport.pageX : 0,
    pageY: typeof viewport?.pageY === "number" ? viewport.pageY : 0,
    ...(viewportWidth !== undefined ? { viewportWidth } : {}),
    ...(viewportHeight !== undefined ? { viewportHeight } : {}),
  };
}

async function dispatchTrustedClick(
  lease: Awaited<ReturnType<CdpPageController["acquire"]>>,
  x: number,
  y: number,
  options: {
    button: MouseButton;
    clickCount: number;
    modifiers: Modifier[];
    handleDialogs?: boolean;
  },
  signal?: AbortSignal,
): Promise<TrustedInputResult & { dialog?: { type: string; message: string; accepted: boolean } }> {
  const modifiers = modifiersValue(options.modifiers);
  const button = buttonValue(options.button);
  let committed = false;
  let handledDialog: { type: string; message: string; accepted: boolean } | undefined;
  let pendingDialogResolution: Promise<void> | undefined;
  let unsubscribeDialog: (() => void) | undefined;
  if (options.handleDialogs) {
    try {
      await lease.send("Page.enable");
    } catch {
      // Non-fatal if Page domain is already enabled or unavailable.
    }
    unsubscribeDialog = lease.subscribe((method, params) => {
      if (method !== "Page.javascriptDialogOpening") return;
      const record =
        params && typeof params === "object" ? (params as Record<string, unknown>) : {};
      const dialogType = typeof record.type === "string" ? record.type : "alert";
      const dialogMessage = typeof record.message === "string" ? record.message : "";
      if (!["alert", "confirm", "prompt", "beforeunload"].includes(dialogType)) return;
      pendingDialogResolution = lease
        .send("Page.handleJavaScriptDialog", { accept: true })
        .then(() => {
          handledDialog = { type: dialogType, message: dialogMessage, accepted: true };
        })
        .catch(() => {
          handledDialog = { type: dialogType, message: dialogMessage, accepted: false };
        });
    });
  }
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
    const totalClicks = Math.max(1, Math.min(3, options.clickCount));
    for (let click = 1; click <= totalClicks; click += 1) {
      await lease.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button,
        buttons: button === "left" ? 1 : button === "middle" ? 4 : 2,
        clickCount: click,
        modifiers,
      });
      await lease.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button,
        buttons: 0,
        clickCount: click,
        modifiers,
      });
    }
    if (pendingDialogResolution) {
      await pendingDialogResolution;
    }
    signal?.throwIfAborted();
    return {
      inputTrust: "trusted",
      eventTrust: "browser",
      ...(handledDialog ? { dialog: handledDialog } : {}),
    };
  } catch (error) {
    if (committed) {
      throw domainError(
        "UNCERTAIN_SIDE_EFFECT",
        "Trusted mouse input was partially submitted; do not replay automatically",
        true,
      );
    }
    throw error;
  } finally {
    unsubscribeDialog?.();
  }
}

const KEY_CODES: Record<string, { code: string; keyCode: number }> = {
  Enter: { code: "Enter", keyCode: 13 },
  Escape: { code: "Escape", keyCode: 27 },
  Tab: { code: "Tab", keyCode: 9 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  Insert: { code: "Insert", keyCode: 45 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  Space: { code: "Space", keyCode: 32 },
};

const SPECIAL_KEY_ALIASES: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  numpadenter: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  ins: "Insert",
  arrowup: "ArrowUp",
  up: "ArrowUp",
  arrowdown: "ArrowDown",
  down: "ArrowDown",
  arrowleft: "ArrowLeft",
  left: "ArrowLeft",
  arrowright: "ArrowRight",
  right: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  space: "Space",
};

const MODIFIER_ALIASES: Record<string, Modifier> = {
  ctrl: "ctrl",
  control: "ctrl",
  shift: "shift",
  alt: "alt",
  option: "alt",
  meta: "meta",
  cmd: "meta",
  command: "meta",
};

function canonicalSpecialKey(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const alias = SPECIAL_KEY_ALIASES[trimmed.toLowerCase()];
  if (alias) return alias;
  if (/^F(?:[1-9]|1[0-2])$/iu.test(trimmed)) return trimmed.toUpperCase();
  return undefined;
}

export function parseKeyChordToken(
  raw: string,
): { key: string; modifiers: Modifier[] } | undefined {
  const unwrapped =
    raw.length >= 3 && raw.startsWith("{") && raw.endsWith("}") ? raw.slice(1, -1) : raw;
  const directSpecial = canonicalSpecialKey(unwrapped);
  if (directSpecial) {
    return { key: directSpecial, modifiers: [] };
  }
  if (!unwrapped.includes("+") || unwrapped.includes("\n") || unwrapped.includes("\t")) {
    return undefined;
  }
  const parts = unwrapped
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length < 2) return undefined;
  const modifiers: Modifier[] = [];
  for (let i = 0; i < parts.length - 1; i += 1) {
    const mod = MODIFIER_ALIASES[parts[i]!.toLowerCase()];
    if (!mod) return undefined;
    if (!modifiers.includes(mod)) modifiers.push(mod);
  }
  const mainRaw = parts[parts.length - 1]!;
  const mainSpecial = canonicalSpecialKey(mainRaw);
  if (mainSpecial) {
    return { key: mainSpecial, modifiers };
  }
  if (mainRaw.length === 1) {
    return { key: mainRaw, modifiers };
  }
  return undefined;
}

function keyDetails(key: string): { key: string; code: string; keyCode: number; text?: string } {
  const canonical = canonicalSpecialKey(key) ?? key;
  const known = KEY_CODES[canonical === " " ? "Space" : canonical];
  if (known) return { key: canonical === "Space" ? " " : canonical, ...known };
  if (/^F(?:[1-9]|1[0-2])$/u.test(canonical)) {
    return { key: canonical, code: canonical, keyCode: 111 + Number(canonical.slice(1)) };
  }
  if (canonical.length === 1) {
    const upper = canonical.toUpperCase();
    return {
      key: canonical,
      code: /[A-Z]/u.test(upper) ? `Key${upper}` : /\d/u.test(canonical) ? `Digit${canonical}` : "",
      keyCode: upper.charCodeAt(0),
      text: canonical,
    };
  }
  return { key: canonical, code: "", keyCode: 0 };
}

function editingCommandsForKey(key: string, modifiers: readonly Modifier[]): string[] {
  const hasPrimary = modifiers.includes("ctrl") || modifiers.includes("meta");
  if (!hasPrimary || modifiers.includes("alt")) return [];
  const lower = key.toLowerCase();
  const hasShift = modifiers.includes("shift");
  if (!hasShift && lower === "a") return ["selectAll"];
  if (!hasShift && lower === "c") return ["copy"];
  if (!hasShift && lower === "x") return ["cut"];
  if (!hasShift && lower === "v") return ["paste"];
  if (!hasShift && lower === "z") return ["undo"];
  if ((hasShift && lower === "z") || (!hasShift && lower === "y")) return ["redo"];
  return [];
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
  offset: {
    pageX: number;
    pageY: number;
    viewportWidth?: number;
    viewportHeight?: number;
  },
): { x: number; y: number } {
  if (command.space === "normalized") {
    if (command.x < 0 || command.x > 1 || command.y < 0 || command.y > 1) {
      throw domainError(
        "NOT_FOUND",
        "normalized 坐标范围为 0..1（视口相对比例），当前坐标超出范围；像素坐标请使用 space='viewport'",
      );
    }
    if (!offset.viewportWidth || !offset.viewportHeight) {
      throw domainError("NOT_FOUND", "The page viewport dimensions are unavailable");
    }
    return {
      x: Math.min(Math.max(0, offset.viewportWidth - 0.5), command.x * offset.viewportWidth),
      y: Math.min(Math.max(0, offset.viewportHeight - 0.5), command.y * offset.viewportHeight),
    };
  }
  const documentX =
    command.space === "viewport"
      ? command.x + offset.pageX
      : command.space === "element"
        ? (command.originX ?? 0) + command.x
        : command.x;
  const documentY =
    command.space === "viewport"
      ? command.y + offset.pageY
      : command.space === "element"
        ? (command.originY ?? 0) + command.y
        : command.y;
  return { x: documentX - offset.pageX, y: documentY - offset.pageY };
}

const TRUSTED_INSERT_CHUNK_CHARS = 2_000;

async function insertTrustedText(
  lease: CdpLease,
  text: string,
  signal?: AbortSignal,
): Promise<void> {
  if (text.length <= TRUSTED_INSERT_CHUNK_CHARS) {
    signal?.throwIfAborted();
    await lease.send("Input.insertText", { text });
    return;
  }
  let offset = 0;
  while (offset < text.length) {
    signal?.throwIfAborted();
    let end = Math.min(offset + TRUSTED_INSERT_CHUNK_CHARS, text.length);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        end -= 1;
      }
    }
    await lease.send("Input.insertText", { text: text.slice(offset, end) });
    offset = end;
  }
}

async function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function dispatchTrustedSendKeys(
  lease: CdpLease,
  keys: string | readonly string[],
  options: { clearFirst?: boolean },
  signal?: AbortSignal,
): Promise<{ stepsDispatched: number }> {
  let stepsDispatched = 0;
  if (options.clearFirst) {
    await dispatchTrustedKey(lease, "a", ["ctrl"], ["selectAll"], signal);
    await waitMs(15, signal);
    await dispatchTrustedKey(lease, "Backspace", [], [], signal);
    await waitMs(15, signal);
    stepsDispatched += 2;
  }
  const items = Array.isArray(keys) ? keys : [keys];
  for (let i = 0; i < items.length; i += 1) {
    const token = items[i]!;
    signal?.throwIfAborted();
    const chord = parseKeyChordToken(token);
    if (chord) {
      await dispatchTrustedKey(
        lease,
        chord.key,
        chord.modifiers,
        editingCommandsForKey(chord.key, chord.modifiers),
        signal,
      );
      stepsDispatched += 1;
    } else {
      const segments = token.split(/(\r\n|\n|\t)/u);
      for (const segment of segments) {
        if (segment.length === 0) continue;
        signal?.throwIfAborted();
        if (segment === "\n" || segment === "\r\n") {
          await dispatchTrustedKey(lease, "Enter", [], [], signal);
          await waitMs(15, signal);
          stepsDispatched += 1;
        } else if (segment === "\t") {
          await dispatchTrustedKey(lease, "Tab", [], [], signal);
          await waitMs(15, signal);
          stepsDispatched += 1;
        } else {
          await insertTrustedText(lease, segment, signal);
          stepsDispatched += 1;
        }
      }
    }
    if (i < items.length - 1) {
      await waitMs(15, signal);
    }
  }
  return { stepsDispatched };
}

async function dispatchTrustedWheel(
  lease: CdpLease,
  x: number,
  y: number,
  direction: "up" | "down" | "left" | "right",
  amount: number,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const absAmount = Math.max(1, Math.round(Math.abs(amount)));
  const deltaX = direction === "left" ? -absAmount : direction === "right" ? absAmount : 0;
  const deltaY = direction === "up" ? -absAmount : direction === "down" ? absAmount : 0;
  await lease.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    button: "none",
    modifiers: 0,
  });
  await lease.send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x,
    y,
    deltaX,
    deltaY,
    modifiers: 0,
  });
}

function resolveBatchPoint(
  x: number,
  y: number,
  space: "viewport" | "normalized",
  viewport: { width: number; height: number },
): { x: number; y: number } {
  if (space === "normalized") {
    if (x < 0 || x > 1 || y < 0 || y > 1) {
      throw domainError(
        "NOT_FOUND",
        `normalized 坐标 (${x}, ${y}) 超出 0..1 范围；像素坐标请指定 space="viewport"`,
      );
    }
    return {
      x: Math.min(Math.max(0, viewport.width - 0.5), x * viewport.width),
      y: Math.min(Math.max(0, viewport.height - 0.5), y * viewport.height),
    };
  }
  return { x, y };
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

  const startClickDiff = async (
    target: PageTarget,
    index?: number,
    revision?: number,
  ): Promise<boolean> => {
    try {
      await synthetic(target, {
        type: "observeClickDiff",
        phase: "start",
        ...(index === undefined ? {} : { index }),
        ...(revision === undefined ? {} : { revision }),
      });
      return true;
    } catch {
      /* Best-effort observer start; never block the click itself. */
      return false;
    }
  };
  const collectClickDiff = async (
    target: PageTarget,
    started: boolean,
  ): Promise<Record<string, unknown> | undefined> => {
    try {
      const diffRaw = await synthetic(target, {
        type: "observeClickDiff",
        ...(started ? { phase: "collect" as const } : {}),
      });
      if (diffRaw && typeof diffRaw === "object") {
        const record = diffRaw as Record<string, unknown>;
        const added = Array.isArray(record.added)
          ? record.added.filter(
              (item): item is string => typeof item === "string" && item.length > 0,
            )
          : [];
        const rawTargetState = record.targetState;
        const targetState =
          rawTargetState &&
          typeof rawTargetState === "object" &&
          !Array.isArray(rawTargetState) &&
          Object.keys(rawTargetState).length > 0
            ? (rawTargetState as Record<string, string | boolean>)
            : undefined;
        const toasts = Array.isArray(record.toasts)
          ? record.toasts.filter(
              (item): item is string => typeof item === "string" && item.length > 0,
            )
          : [];
        const validationErrors = Array.isArray(record.validationErrors)
          ? record.validationErrors.filter(
              (item): item is string => typeof item === "string" && item.length > 0,
            )
          : [];
        const network = Array.isArray(record.network) ? record.network : [];
        const urlChanged =
          record.urlChanged && typeof record.urlChanged === "object"
            ? record.urlChanged
            : undefined;
        if (
          added.length > 0 ||
          targetState ||
          toasts.length > 0 ||
          validationErrors.length > 0 ||
          network.length > 0 ||
          urlChanged
        ) {
          return {
            ...(added.length > 0 ? { added } : {}),
            ...(targetState ? { targetState } : {}),
            ...(toasts.length > 0 ? { toasts } : {}),
            ...(validationErrors.length > 0 ? { validationErrors } : {}),
            ...(network.length > 0 ? { network } : {}),
            ...(urlChanged ? { urlChanged } : {}),
          };
        }
      }
    } catch {
      /* Navigation or content disconnect after click is expected. */
    }
    return undefined;
  };

  const execute = async (target: PageTarget, command: PageCommand, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (command.type === "verifyCode" || command.type === "scrollVerification")
      return chromePageVerification(target, command, signal);
    const isHorizontalCdpScroll =
      command.type === "scroll" &&
      command.index === undefined &&
      (command.direction === "left" || command.direction === "right");
    if (
      command.type !== "click" &&
      command.type !== "clickAt" &&
      command.type !== "dragPath" &&
      command.type !== "input" &&
      command.type !== "pressKey" &&
      command.type !== "sendKeys" &&
      command.type !== "cdpScroll" &&
      command.type !== "cdpBatch" &&
      !isHorizontalCdpScroll &&
      command.type !== "hover" &&
      command.type !== "hoverAt"
    ) {
      return synthetic(target, command);
    }
    if (target.frameId !== 0) {
      if (
        command.type !== "clickAt" &&
        command.type !== "sendKeys" &&
        command.type !== "cdpScroll" &&
        command.type !== "cdpBatch"
      ) {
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
      if (command.type === "sendKeys") {
        const result = await dispatchTrustedSendKeys(
          lease,
          command.keys,
          { ...(command.clearFirst === undefined ? {} : { clearFirst: command.clearFirst }) },
          signal,
        );
        return {
          sent: true,
          stepsDispatched: result.stepsDispatched,
          inputTrust: "trusted",
          eventTrust: "browser",
        };
      }
      if (command.type === "cdpScroll" || command.type === "scroll") {
        const offset = await layoutOffset(lease, target.tabId);
        const viewport = {
          width: offset.viewportWidth ?? 1280,
          height: offset.viewportHeight ?? 720,
        };
        const direction =
          command.type === "cdpScroll"
            ? command.direction
            : (command.direction as "left" | "right");
        const amount =
          command.type === "cdpScroll"
            ? command.amount
            : Math.abs(command.x) > 0
              ? Math.abs(command.x)
              : Math.round(viewport.width * 0.5);
        const space = command.type === "cdpScroll" ? command.space : "viewport";
        const pt =
          command.type === "cdpScroll" && command.x !== undefined && command.y !== undefined
            ? resolveBatchPoint(command.x, command.y, space, viewport)
            : { x: Math.round(viewport.width / 2), y: Math.round(viewport.height / 2) };
        await dispatchTrustedWheel(lease, pt.x, pt.y, direction, amount, signal);
        return {
          scrolled: true,
          direction,
          amount,
          coordinates: pt,
          inputTrust: "trusted",
          eventTrust: "browser",
        };
      }
      if (command.type === "cdpBatch") {
        const offset = await layoutOffset(lease, target.tabId);
        const viewport = {
          width: offset.viewportWidth ?? 1280,
          height: offset.viewportHeight ?? 720,
        };
        const stepReceipts: Array<Record<string, unknown>> = [];
        for (let idx = 0; idx < command.steps.length; idx += 1) {
          const step = command.steps[idx]!;
          signal?.throwIfAborted();
          if (step.action === "click") {
            const pt = resolveBatchPoint(step.x, step.y, step.space, viewport);
            const res = await dispatchTrustedClick(
              lease,
              pt.x,
              pt.y,
              {
                button: step.button,
                clickCount: step.clickCount,
                modifiers: [],
                handleDialogs: true,
              },
              signal,
            );
            stepReceipts.push({
              index: idx,
              action: step.action,
              x: Math.round(pt.x),
              y: Math.round(pt.y),
              clickCount: step.clickCount,
              ...(res.dialog ? { dialog: res.dialog } : {}),
            });
          } else if (step.action === "move") {
            const pt = resolveBatchPoint(step.x, step.y, step.space, viewport);
            await lease.send("Input.dispatchMouseEvent", {
              type: "mouseMoved",
              x: pt.x,
              y: pt.y,
              button: "none",
              modifiers: 0,
            });
            stepReceipts.push({
              index: idx,
              action: step.action,
              x: Math.round(pt.x),
              y: Math.round(pt.y),
            });
          } else if (step.action === "drag") {
            const from = resolveBatchPoint(step.fromX, step.fromY, step.space, viewport);
            const to = resolveBatchPoint(step.toX, step.toY, step.space, viewport);
            let pressed = false;
            try {
              await lease.send("Input.dispatchMouseEvent", {
                type: "mouseMoved",
                x: from.x,
                y: from.y,
                button: "none",
                buttons: 0,
                modifiers: 0,
              });
              pressed = true;
              await lease.send("Input.dispatchMouseEvent", {
                type: "mousePressed",
                x: from.x,
                y: from.y,
                button: "left",
                buttons: 1,
                clickCount: 1,
                modifiers: 0,
              });
              for (let s = 1; s <= step.steps; s += 1) {
                await waitMs(16, signal);
                const ratio = s / step.steps;
                await lease.send("Input.dispatchMouseEvent", {
                  type: "mouseMoved",
                  x: from.x + (to.x - from.x) * ratio,
                  y: from.y + (to.y - from.y) * ratio,
                  button: "left",
                  buttons: 1,
                  modifiers: 0,
                });
              }
              await waitMs(16, signal);
              await lease.send("Input.dispatchMouseEvent", {
                type: "mouseReleased",
                x: to.x,
                y: to.y,
                button: "left",
                buttons: 0,
                clickCount: 1,
                modifiers: 0,
              });
            } catch (error) {
              if (pressed) {
                await lease
                  .send("Input.dispatchMouseEvent", {
                    type: "mouseReleased",
                    x: to.x,
                    y: to.y,
                    button: "left",
                    buttons: 0,
                    clickCount: 1,
                    modifiers: 0,
                  })
                  .catch(() => undefined);
              }
              throw error;
            }
            stepReceipts.push({
              index: idx,
              action: step.action,
              from: { x: Math.round(from.x), y: Math.round(from.y) },
              to: { x: Math.round(to.x), y: Math.round(to.y) },
            });
          } else if (step.action === "sendKeys") {
            const res = await dispatchTrustedSendKeys(
              lease,
              step.keys,
              { ...(step.clearFirst === undefined ? {} : { clearFirst: step.clearFirst }) },
              signal,
            );
            stepReceipts.push({
              index: idx,
              action: step.action,
              stepsDispatched: res.stepsDispatched,
            });
          } else if (step.action === "scroll") {
            const pt =
              step.x !== undefined && step.y !== undefined
                ? resolveBatchPoint(step.x, step.y, step.space, viewport)
                : { x: Math.round(viewport.width / 2), y: Math.round(viewport.height / 2) };
            await dispatchTrustedWheel(lease, pt.x, pt.y, step.direction, step.amount, signal);
            stepReceipts.push({
              index: idx,
              action: step.action,
              direction: step.direction,
              amount: step.amount,
            });
          } else if (step.action === "wait") {
            await waitMs(step.ms, signal);
            stepReceipts.push({ index: idx, action: step.action, ms: step.ms });
          }
          if (idx < command.steps.length - 1 && step.action !== "wait") {
            await waitMs(25, signal);
          }
        }
        if (command.settleMs > 0) {
          await waitMs(command.settleMs, signal);
        }
        return {
          executed: stepReceipts.length,
          steps: stepReceipts,
          viewport,
          inputTrust: "trusted",
          eventTrust: "browser",
        };
      }
      if (command.type === "dragPath") {
        let vw = 1280;
        let vh = 720;
        try {
          const offset = await layoutOffset(lease, target.tabId);
          if (offset.viewportWidth && offset.viewportWidth > 0) vw = offset.viewportWidth;
          if (offset.viewportHeight && offset.viewportHeight > 0) vh = offset.viewportHeight;
        } catch {
          /* Fall back to default viewport size when layout metrics are unavailable. */
        }
        const waypoints = command.points.map((pt) =>
          command.space === "normalized"
            ? { x: Math.round(pt.x * vw), y: Math.round(pt.y * vh) }
            : { x: Math.round(pt.x), y: Math.round(pt.y) },
        );
        const first = waypoints[0];
        const last = waypoints.at(-1);
        if (!first || !last) {
          throw domainError("NOT_FOUND", "dragPath requires at least 2 points");
        }
        const stepsPerSeg = Math.max(1, Math.min(20, command.stepsPerSegment ?? 4));
        const waitFrame = () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 16);
          });
        let dispatchedPoints = 0;
        let pressed = false;
        try {
          signal?.throwIfAborted();
          await sendPointerCue(
            target,
            {
              type: "pointerCue",
              x: first.x,
              y: first.y,
              action: "拖拽",
              pulse: false,
              dwell: false,
            },
            signal,
          );
          await lease.send("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: first.x,
            y: first.y,
            button: "none",
            buttons: 0,
            modifiers: 0,
          });
          signal?.throwIfAborted();
          pressed = true;
          await lease.send("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: first.x,
            y: first.y,
            button: "left",
            buttons: 1,
            clickCount: 1,
            modifiers: 0,
          });
          dispatchedPoints += 1;
          for (let seg = 0; seg < waypoints.length - 1; seg += 1) {
            const a = waypoints[seg]!;
            const b = waypoints[seg + 1]!;
            for (let step = 1; step <= stepsPerSeg; step += 1) {
              signal?.throwIfAborted();
              await waitFrame();
              const ratio = step / stepsPerSeg;
              const x = Math.round(a.x + (b.x - a.x) * ratio);
              const y = Math.round(a.y + (b.y - a.y) * ratio);
              await lease.send("Input.dispatchMouseEvent", {
                type: "mouseMoved",
                x,
                y,
                button: "left",
                buttons: 1,
                modifiers: 0,
              });
              dispatchedPoints += 1;
            }
          }
          await waitFrame();
          await lease.send("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: last.x,
            y: last.y,
            button: "left",
            buttons: 0,
            clickCount: 1,
            modifiers: 0,
          });
          return {
            dragged: true,
            dispatchedPoints,
            inputTrust: "trusted",
            eventTrust: "browser",
          };
        } catch (error) {
          if (pressed) {
            await lease
              .send("Input.dispatchMouseEvent", {
                type: "mouseReleased",
                x: last.x,
                y: last.y,
                button: "left",
                buttons: 0,
                clickCount: 1,
                modifiers: 0,
              })
              .catch(() => undefined);
          }
          throw error;
        }
      }
      if (command.type === "click") {
        const clickEffect =
          command.button === "right"
            ? ("right-click" as const)
            : (command.clickCount ?? 1) >= 2
              ? ("double-click" as const)
              : ("click" as const);
        const clickAction =
          clickEffect === "right-click"
            ? "右键点击"
            : clickEffect === "double-click"
              ? "双击"
              : "点击";
        const rect = await resolveVerifiedRect(
          target,
          synthetic,
          command.index,
          command.revision,
          "click",
          undefined,
          signal,
        );
        const isBackgroundTab = rect.backgroundTab === true;
        if (!isBackgroundTab) {
          await sendPointerCue(
            target,
            {
              type: "pointerCue",
              index: command.index,
              ...(command.revision === undefined ? {} : { revision: command.revision }),
              action: clickAction,
              effect: clickEffect,
              pulse: true,
              dwell: true,
            },
            signal,
          );
        }
        // Start DOM mutation observer BEFORE dispatching the click on foreground tabs;
        // background tabs skip pointerCue + observeClickDiff to avoid 3 throttled serial IPCs.
        const clickDiffStarted = isBackgroundTab
          ? false
          : await startClickDiff(target, command.index, command.revision);
        const clickPoint = hitPointForRect(rect);
        const result = await dispatchTrustedClick(
          lease,
          clickPoint.x,
          clickPoint.y,
          {
            button: command.button ?? "left",
            clickCount: command.clickCount ?? 1,
            modifiers: command.modifiers ?? [],
            handleDialogs: true,
          },
          signal,
        );
        const domDiff = isBackgroundTab
          ? undefined
          : await collectClickDiff(target, clickDiffStarted);
        return {
          clicked: true,
          verified: "trusted-input-submitted",
          ...result,
          ...(isBackgroundTab ? { backgroundTab: true } : {}),
          ...(domDiff ? { domDiff } : {}),
        };
      }
      if (command.type === "clickAt") {
        if ((command.modifiers ?? []).length > 0) {
          throw domainError(
            "UNSUPPORTED_PAGE",
            "Trusted coordinate clicks with modifiers are not supported; use an element click or unmodified coordinates",
          );
        }
        const clickEffect =
          command.button === "right"
            ? ("right-click" as const)
            : (command.clickCount ?? 1) >= 2
              ? ("double-click" as const)
              : ("click" as const);
        const clickAction =
          clickEffect === "right-click"
            ? "右键点击"
            : clickEffect === "double-click"
              ? "双击"
              : "点击";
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
        const offset = await layoutOffset(lease, target.tabId);
        const coordinates = coordinateInput(command, offset);
        await sendPointerCue(
          target,
          {
            type: "pointerCue",
            x: coordinates.x,
            y: coordinates.y,
            action: clickAction,
            effect: clickEffect,
            pulse: true,
            dwell: true,
          },
          signal,
        );
        const clickDiffStarted = await startClickDiff(target);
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
        const domDiff = await collectClickDiff(target, clickDiffStarted);
        return {
          clicked: true,
          verified: "trusted-input-submitted",
          ...(resolution && typeof resolution === "object" ? resolution : {}),
          coordinates,
          ...result,
          ...(domDiff ? { domDiff } : {}),
        };
      }
      if (command.type === "hover" || command.type === "hoverAt") {
        let centerX: number;
        let centerY: number;
        let syntheticResult: Record<string, unknown> | undefined;
        if (command.type === "hover") {
          const rect = await resolveVerifiedRect(
            target,
            synthetic,
            command.index,
            command.revision,
            "click",
            "悬停",
            signal,
          );
          const pt = hitPointForRect(rect);
          centerX = pt.x;
          centerY = pt.y;
          // Dispatch synthetic hover events first so the operation pointer overlay is hidden
          // before CDP hit-testing (DOM.getNodeForLocation) and mouseMoved run.
          try {
            await synthetic(target, command);
          } catch {
            /* Continue with CDP hover even if synthetic dispatch fails. */
          }
        } else {
          const raw = (await synthetic(target, command)) as
            | { coordinates?: { x?: number; y?: number }; hit?: string }
            | undefined;
          const coords = raw?.coordinates;
          if (typeof coords?.x !== "number" || typeof coords?.y !== "number") {
            return raw ?? { hovered: true };
          }
          centerX = coords.x;
          centerY = coords.y;
          syntheticResult = raw as Record<string, unknown>;
        }
        try {
          await lease.send("Emulation.setFocusEmulationEnabled", { enabled: true });
        } catch {
          /* Ignore if focus emulation is unavailable. */
        }
        await lease.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: centerX,
          y: centerY,
          button: "none",
          modifiers: 0,
        });
        // Force CSS :hover pseudo-state via CDP on the target node and its nearest ancestors
        // (e.g. `.menu:hover .menu-panel` where `:hover` is styled on the wrapper container)
        // so hover-only menus stay revealed across subsequent page_snapshot turns.
        try {
          await lease.send("DOM.enable");
          await lease.send("CSS.enable");
          const doc = (await lease.send("DOM.getDocument", { depth: -1 })) as
            | { root?: { nodeId?: number; nodeType?: number; children?: unknown[] } }
            | undefined;
          const parentById = new Map<number, number>();
          const nodeTypeById = new Map<number, number>();
          const stack: Array<{ nodeId?: number; nodeType?: number; children?: unknown[] }> =
            doc?.root ? [doc.root] : [];
          while (stack.length > 0) {
            const current = stack.pop();
            if (!current || typeof current.nodeId !== "number") continue;
            if (typeof current.nodeType === "number") {
              nodeTypeById.set(current.nodeId, current.nodeType);
            }
            if (Array.isArray(current.children)) {
              for (const child of current.children) {
                if (child && typeof child === "object" && "nodeId" in child) {
                  const childObj = child as {
                    nodeId?: number;
                    nodeType?: number;
                    children?: unknown[];
                  };
                  if (typeof childObj.nodeId === "number") {
                    parentById.set(childObj.nodeId, current.nodeId);
                    stack.push(childObj);
                  }
                }
              }
            }
          }
          const loc = (await lease.send("DOM.getNodeForLocation", {
            x: Math.round(centerX),
            y: Math.round(centerY),
            includeUserAgentShadowDOM: false,
          })) as { nodeId?: number; backendNodeId?: number } | undefined;
          let nodeId = typeof loc?.nodeId === "number" && loc.nodeId > 0 ? loc.nodeId : undefined;
          if (!nodeId && typeof loc?.backendNodeId === "number") {
            const pushed = (await lease.send("DOM.pushNodesByBackendIdsToFrontend", {
              backendNodeIds: [loc.backendNodeId],
            })) as { nodeIds?: number[] } | undefined;
            if (typeof pushed?.nodeIds?.[0] === "number" && pushed.nodeIds[0] > 0) {
              nodeId = pushed.nodeIds[0];
            }
          }
          let cur: number | undefined = nodeId;
          for (let depth = 0; cur && depth < 6; depth += 1) {
            const nType = nodeTypeById.get(cur);
            if (nType === undefined || nType === 1) {
              try {
                await lease.send("CSS.forcePseudoState", {
                  nodeId: cur,
                  forcedPseudoClasses: ["hover"],
                });
              } catch {
                /* Skip non-element nodes (e.g. #text / #document) and continue walking ancestors. */
              }
            }
            cur = parentById.get(cur);
          }
        } catch {
          /* Best-effort CSS :hover persistence; mouseMoved already dispatched. */
        }
        return {
          ...(syntheticResult ?? {}),
          hovered: true,
          inputTrust: "trusted",
          eventTrust: "browser",
        };
      }
      if (command.type === "input") {
        if (command.index === undefined) {
          const focusResult = await synthetic(target, {
            type: "verifyElementFocus",
            ...(command.allowSensitive === undefined
              ? {}
              : { allowSensitive: command.allowSensitive }),
          });
          if (
            !focusResult ||
            typeof focusResult !== "object" ||
            !("verified" in focusResult) ||
            focusResult.verified !== true
          ) {
            throw domainError("STALE_TARGET", "无法确认输入焦点，请先点击输入框或指定 idx 后重试");
          }
          const typeDetail = command.value.length > 0 ? `${command.value.length} 字符` : undefined;
          await sendPointerCue(
            target,
            {
              type: "pointerCue",
              action: "输入",
              effect: "type",
              ...(typeDetail ? { detail: typeDetail } : {}),
              pulse: true,
              dwell: true,
            },
            signal,
          );
          signal?.throwIfAborted();
          try {
            await insertTrustedText(lease, command.value, signal);
          } catch {
            void synthetic(target, {
              type: "exclusiveControl",
              action: "reportFailure",
              actionName: "input",
              code: "UNCERTAIN_SIDE_EFFECT",
              detail: "文字输入回执未确认",
            }).catch(() => undefined);
            throw domainError("UNCERTAIN_SIDE_EFFECT", "文字输入回执未确认，禁止自动重放", true);
          }
          return {
            input: true,
            inputTrust: "trusted",
            eventTrust: "browser",
          };
        }
        const rect = await resolveVerifiedRect(
          target,
          synthetic,
          command.index,
          command.revision,
          "input",
          "输入",
          signal,
          command.allowSensitive,
        );
        if (rect.constrainedInput) {
          const result = await synthetic(target, command);
          return {
            ...(typeof result === "object" && result !== null ? result : { input: true }),
            inputTrust: "synthetic",
            eventTrust: "untrusted",
          };
        }
        const typeDetail = rect.sensitive
          ? "••••"
          : command.value.length > 0
            ? `${command.value.length} 字符`
            : undefined;
        await sendPointerCue(
          target,
          {
            type: "pointerCue",
            index: command.index,
            ...(command.revision === undefined ? {} : { revision: command.revision }),
            action: "输入",
            effect: "type",
            ...(typeDetail ? { detail: typeDetail } : {}),
            pulse: true,
            dwell: true,
          },
          signal,
        );
        const checkFocus = async (): Promise<boolean> => {
          const result = await synthetic(target, {
            type: "verifyElementFocus",
            index: command.index,
            ...(command.revision === undefined ? {} : { revision: command.revision }),
            ...(command.allowSensitive === undefined
              ? {}
              : { allowSensitive: command.allowSensitive }),
          });
          return Boolean(
            result &&
              typeof result === "object" &&
              "verified" in result &&
              result.verified === true,
          );
        };
        const verifyFocus = async () => {
          if (!(await checkFocus())) {
            throw domainError("STALE_TARGET", "无法确认输入焦点，请重新读取页面");
          }
        };
        if (command.mode === "append") {
          const alreadyFocused = await checkFocus().catch(() => false);
          if (!alreadyFocused) {
            const inputPoint = hitPointForRect(rect);
            await dispatchTrustedClick(
              lease,
              inputPoint.x,
              inputPoint.y,
              {
                button: "left",
                clickCount: 1,
                modifiers: [],
              },
              signal,
            );
            await verifyFocus();
            await dispatchTrustedKey(lease, "End", [], undefined, signal);
          }
        } else {
          const inputPoint = hitPointForRect(rect);
          await dispatchTrustedClick(
            lease,
            inputPoint.x,
            inputPoint.y,
            {
              button: "left",
              clickCount: 1,
              modifiers: [],
            },
            signal,
          );
          await verifyFocus();
          await dispatchTrustedKey(lease, "a", ["ctrl"], ["selectAll"], signal);
          await verifyFocus();
        }
        signal?.throwIfAborted();
        try {
          await insertTrustedText(lease, command.value, signal);
        } catch {
          void synthetic(target, {
            type: "exclusiveControl",
            action: "reportFailure",
            actionName: "input",
            code: "UNCERTAIN_SIDE_EFFECT",
            detail: "文字输入回执未确认",
          }).catch(() => undefined);
          throw domainError("UNCERTAIN_SIDE_EFFECT", "文字输入回执未确认，禁止自动重放", true);
        }
        let readback: { value: string; length: number } | undefined;
        if (!rect.sensitive && !rect.combobox && !command.allowSensitive) {
          try {
            const raw = await synthetic(target, {
              type: "getElementText",
              index: command.index,
              ...(command.revision === undefined ? {} : { revision: command.revision }),
            });
            if (raw && typeof raw === "object" && "text" in raw && typeof raw.text === "string") {
              const text = raw.text;
              readback = {
                value: text.length > 500 ? `${text.slice(0, 500)}…` : text,
                length: text.length,
              };
            }
          } catch {
            /* Best-effort readback; input itself already succeeded. */
          }
        }
        return {
          input: true,
          inputTrust: "trusted",
          eventTrust: "browser",
          ...(readback ? readback : {}),
        };
      }
      const keyCombo = command.modifiers?.length
        ? `${command.modifiers.map((mod) => mod.toUpperCase()).join("+")}+${command.key}`
        : command.key;
      const keyLabel = `⌨ ${keyCombo}`;
      if (command.index !== undefined) {
        const rect = await elementRect(target, command.index, command.revision);
        assertWritable(rect, "click");
        const keyPoint = hitPointForRect(rect);
        await synthetic(target, {
          type: "verifyElementHit",
          index: command.index,
          x: keyPoint.x,
          y: keyPoint.y,
          ...(command.revision === undefined ? {} : { revision: command.revision }),
        });
        await sendPointerCue(
          target,
          {
            type: "pointerCue",
            index: command.index,
            ...(command.revision === undefined ? {} : { revision: command.revision }),
            action: keyLabel,
            effect: "key",
            detail: keyCombo,
            pulse: true,
            dwell: true,
          },
          signal,
        );
        await dispatchTrustedClick(
          lease,
          keyPoint.x,
          keyPoint.y,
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
            effect: "key",
            detail: keyCombo,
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
        editingCommandsForKey(command.key, command.modifiers ?? []),
        signal,
      );
      return { pressed: command.key, ...result };
    } finally {
      lease.release();
    }
  };
  return (target, command, signal) =>
    [
      "click",
      "clickAt",
      "dragPath",
      "input",
      "pressKey",
      "sendKeys",
      "cdpScroll",
      "cdpBatch",
      "hover",
      "hoverAt",
    ].includes(command.type) ||
    (command.type === "scroll" &&
      command.index === undefined &&
      (command.direction === "left" || command.direction === "right"))
      ? inputQueue.run(target.tabId, () => execute(target, command, signal))
      : execute(target, command, signal);
}
