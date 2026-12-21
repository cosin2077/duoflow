import { PRODUCT_NAME } from "@duoflow/brand";
import {
  type ClickAtCommand,
  type ClickAtTargetResolution,
  type DragPathCommand,
  PageControlError,
  type PointerEffect,
  type ResolveClickAtCommand,
} from "../features/page-control/types";
import { startCausalDeltaCapture } from "./action-causal-delta";
import { clickElementAt } from "./dom-actions";
import {
  abortError,
  type ClickOutcome,
  clickEffectSignature,
  clickTargetRisk,
  coordinateActionTarget,
  hitDescription,
  isExtensionMutationTarget,
  mayNavigateCurrentTab,
  type NearbyInteractiveCandidate,
} from "./executor-dom-helpers";
import type { VisualGroundingViewport } from "./executor-visual-grounding";
import type { NetworkObserver } from "./network-observer";
import type { AgentOperationPointer } from "./operation-pointer";

export interface PointerActionsHost {
  document: Document;
  network: NetworkObserver;
  coordinateTargetTokens: WeakMap<Element, { actionTarget: Element; token: string }>;
  getLastVisualGroundingViewport(): VisualGroundingViewport | undefined;
  operationSignal(signal?: AbortSignal): AbortSignal;
  getOperationPointer(): AgentOperationPointer | undefined;
  showOperationPointer(
    element: Element,
    action: string,
    pulse?: boolean,
    point?: { x: number; y: number },
    effect?: PointerEffect,
    detail?: string,
  ): void;
  hideOperationPointer(): void;
  dwellForDemoPointer(signal?: AbortSignal): Promise<void>;
  findNearbyInteractiveCandidates(
    clientX: number,
    clientY: number,
    maxRadiusPx?: number,
  ): NearbyInteractiveCandidate[];
}

export async function executeDragPath(
  host: PointerActionsHost,
  command: DragPathCommand,
  signal?: AbortSignal,
): Promise<{ dragged: true; dispatchedPoints: number }> {
  const operationSignal = host.operationSignal(signal);
  if (operationSignal.aborted) throw abortError(operationSignal);
  const { document } = host;
  const view = document.defaultView;
  const vw = Math.max(1, view?.innerWidth ?? 1280);
  const vh = Math.max(1, view?.innerHeight ?? 720);
  const toViewport = (pt: { x: number; y: number }) =>
    command.space === "normalized"
      ? { x: Math.round(pt.x * vw), y: Math.round(pt.y * vh) }
      : { x: Math.round(pt.x), y: Math.round(pt.y) };

  const waypoints = command.points.map(toViewport);
  const first = waypoints[0];
  const last = waypoints.at(-1);
  if (!first || !last) {
    throw new PageControlError("NOT_FOUND", "dragPath requires at least 2 points");
  }

  const startTarget =
    document.elementFromPoint?.(first.x, first.y) ?? document.body ?? document.documentElement;
  if (!startTarget) {
    throw new PageControlError("NOT_FOUND", "No element found at dragPath start point");
  }

  const dispatch = (target: Element, type: string, x: number, y: number, buttons: number) => {
    const common = {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      button: 0,
      buttons,
    };
    if (type.startsWith("pointer") && typeof PointerEvent !== "undefined") {
      target.dispatchEvent(
        new PointerEvent(type, {
          ...common,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
        }),
      );
    } else if (typeof MouseEvent !== "undefined") {
      target.dispatchEvent(new MouseEvent(type, common));
    }
  };

  const nextFrame = () =>
    new Promise<void>((resolve) => {
      if (typeof view?.requestAnimationFrame === "function") {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        view.requestAnimationFrame(finish);
        // Fallback timer when tab is backgrounded and RAF is throttled
        setTimeout(finish, 20);
      } else {
        setTimeout(resolve, 16);
      }
    });

  const pointer = host.getOperationPointer();
  let dispatchedPoints = 0;
  try {
    pointer?.moveTo(first.x, first.y);
    dispatch(startTarget, "pointerdown", first.x, first.y, 1);
    dispatch(startTarget, "mousedown", first.x, first.y, 1);
    dispatchedPoints += 1;

    const stepsPerSeg = Math.max(1, Math.min(20, command.stepsPerSegment ?? 4));
    for (let seg = 0; seg < waypoints.length - 1; seg += 1) {
      const a = waypoints[seg];
      const b = waypoints[seg + 1];
      if (!a || !b) continue;
      for (let step = 1; step <= stepsPerSeg; step += 1) {
        if (operationSignal.aborted) throw abortError(operationSignal);
        await nextFrame();
        const ratio = step / stepsPerSeg;
        const x = Math.round(a.x + (b.x - a.x) * ratio);
        const y = Math.round(a.y + (b.y - a.y) * ratio);
        const hit = document.elementFromPoint?.(x, y) ?? startTarget;
        pointer?.moveTo(x, y);
        dispatch(hit, "pointermove", x, y, 1);
        dispatch(hit, "mousemove", x, y, 1);
        dispatchedPoints += 1;
      }
    }

    await nextFrame();
    const endTarget = document.elementFromPoint?.(last.x, last.y) ?? startTarget;
    dispatch(endTarget, "pointerup", last.x, last.y, 0);
    dispatch(endTarget, "mouseup", last.x, last.y, 0);
    return { dragged: true, dispatchedPoints };
  } finally {
    host.hideOperationPointer();
  }
}

export function resolveClickAtTarget(
  host: PointerActionsHost,
  command: ResolveClickAtCommand,
): {
  target: Element;
  actionTarget: Element;
  clientX: number;
  clientY: number;
  resolution: ClickAtTargetResolution;
} {
  const { document } = host;
  const view = document.defaultView;
  if (!view) throw new PageControlError("NOT_FOUND", "The page viewport is unavailable");
  let clientX: number;
  let clientY: number;
  if (command.space === "normalized") {
    if (command.x < 0 || command.x > 1 || command.y < 0 || command.y > 1) {
      throw new PageControlError(
        "NOT_FOUND",
        "normalized 坐标范围为 0..1（视口相对比例），当前坐标超出范围；像素坐标请使用 space='viewport'",
      );
    }
    clientX = Math.min(Math.max(0, view.innerWidth - 0.5), command.x * view.innerWidth);
    // Compensate for Chrome debugger infobar / toolbar height contraction (e.g. 896 -> 840px)
    // plus any accompanying Chrome scroll-anchoring shift between the reference screenshot and click_at.
    const refVp = host.getLastVisualGroundingViewport();
    const heightDelta = refVp ? Math.abs(refVp.height - view.innerHeight) : 0;
    const scrollDelta = refVp ? view.scrollY - refVp.scrollY : 0;
    if (
      refVp &&
      Date.now() - refVp.capturedAt < 90_000 &&
      refVp.width === view.innerWidth &&
      heightDelta >= 16 &&
      heightDelta <= 140 &&
      Math.abs(scrollDelta) <= 140
    ) {
      const compensatedY = command.y * refVp.height - scrollDelta;
      if (compensatedY < 0 || compensatedY >= view.innerHeight) {
        throw new PageControlError(
          "STALE_TARGET",
          `视口高度在截图后发生变化（${refVp.width}x${refVp.height} → ${view.innerWidth}x${view.innerHeight}），目标已超出当前可视区，请重新调用 take_screenshot 后再点击`,
        );
      }
      clientY = Math.min(Math.max(0, view.innerHeight - 0.5), compensatedY);
    } else {
      clientY = Math.min(Math.max(0, view.innerHeight - 0.5), command.y * view.innerHeight);
    }
  } else {
    if (
      command.space === "viewport" &&
      view.innerWidth >= 100 &&
      view.innerHeight >= 100 &&
      command.x > 0 &&
      command.x <= 1 &&
      command.y > 0 &&
      command.y <= 1
    ) {
      throw new PageControlError(
        "NOT_FOUND",
        `坐标 (${command.x}, ${command.y}) 落在 0..1 区间但 space="viewport"（像素坐标）；如为视口相对比例请改传 space="normalized"`,
      );
    }
    const documentX =
      command.space === "viewport"
        ? command.x + view.scrollX
        : command.space === "element"
          ? (command.originX ?? 0) + command.x
          : command.x;
    const documentY =
      command.space === "viewport"
        ? command.y + view.scrollY
        : command.space === "element"
          ? (command.originY ?? 0) + command.y
          : command.y;
    clientX = documentX - view.scrollX;
    clientY = documentY - view.scrollY;
  }
  if (clientX < 0 || clientY < 0 || clientX >= view.innerWidth || clientY >= view.innerHeight) {
    throw new PageControlError("NOT_FOUND", "The coordinate is outside the visible viewport");
  }
  let hitStack: Element[] = [];
  try {
    hitStack = document.elementsFromPoint?.(clientX, clientY) ?? [];
  } catch {
    hitStack = [];
  }
  if (hitStack.length === 0) {
    const topTarget = document.elementFromPoint?.(clientX, clientY);
    if (topTarget) hitStack.push(topTarget);
  }
  const target = hitStack.find((element) => !isExtensionMutationTarget(element));
  if (!target && hitStack.some(isExtensionMutationTarget)) {
    throw new PageControlError(
      "PERMISSION_DENIED",
      `Coordinate clicks cannot target ${PRODUCT_NAME} UI`,
    );
  }
  if (!target) throw new PageControlError("NOT_FOUND", "No page element exists at the coordinate");
  const actionTarget = coordinateActionTarget(target);
  let tokenEntry = host.coordinateTargetTokens.get(target);
  if (tokenEntry?.actionTarget !== actionTarget) {
    tokenEntry = { actionTarget, token: crypto.randomUUID() };
    host.coordinateTargetTokens.set(target, tokenEntry);
  }
  return {
    target,
    actionTarget,
    clientX,
    clientY,
    resolution: {
      hit: hitDescription(target),
      risk:
        clickTargetRisk(actionTarget) === "page-commit" || clickTargetRisk(target) === "page-commit"
          ? "page-commit"
          : clickTargetRisk(actionTarget),
      targetToken: tokenEntry.token,
    },
  };
}

export async function observeElementClickEffect(
  document: Document,
  network: NetworkObserver,
  target: Element,
  dispatch: () => boolean | undefined,
  hit?: string,
  canNavigateCurrentTab = false,
): Promise<ClickOutcome> {
  const beforeUrl = document.location.href;
  const beforeSignature = clickEffectSignature(target);
  const causalCapture = startCausalDeltaCapture(document, network, {
    targetElement: target,
    maxLifetimeMs: 2_000,
  });
  let observedMutation = false;
  const MutationObserverConstructor = document.defaultView?.MutationObserver ?? MutationObserver;
  const observer = new MutationObserverConstructor((records) => {
    if (records.some((record) => !isExtensionMutationTarget(record.target))) {
      observedMutation = true;
    }
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  let defaultPrevented = false;
  try {
    defaultPrevented = dispatch() === false;
    await Promise.resolve();
    const view = document.defaultView;
    await new Promise<void>((resolve) => {
      if (view) view.setTimeout(resolve, 0);
      else globalThis.setTimeout(resolve, 0);
    });
  } finally {
    observer.disconnect();
  }
  const delta = await causalCapture.collect(0);
  const verified =
    document.location.href !== beforeUrl ||
    clickEffectSignature(target) !== beforeSignature ||
    observedMutation ||
    Boolean(delta.network?.length);
  const navigationPending = canNavigateCurrentTab && !defaultPrevented && !verified;
  return {
    clicked: true,
    verified,
    ...(navigationPending ? { navigation_pending: true as const } : {}),
    ...(hit === undefined ? {} : { hit }),
    ...(delta.toasts ? { toasts: delta.toasts } : {}),
    ...(delta.validationErrors ? { validationErrors: delta.validationErrors } : {}),
    ...(delta.network ? { network: delta.network } : {}),
    ...(verified
      ? {}
      : {
          message: navigationPending
            ? "导航点击已派发，但当前文档尚未观察到跳转；若页面未加载新地址，请重新截图或调用 page_snapshot 验证。"
            : "点击事件已派发，但未观察到页面变化；请调用 page_snapshot 或 wait_for 验证结果后再继续。",
        }),
  };
}

export async function executeClickAt(
  host: PointerActionsHost,
  command: ClickAtCommand,
  signal?: AbortSignal,
): Promise<ClickOutcome> {
  const operationSignal = host.operationSignal(signal);
  if (operationSignal.aborted) throw abortError(operationSignal);
  const { target, actionTarget, clientX, clientY, resolution } = resolveClickAtTarget(host, {
    type: "resolveClickAt",
    x: command.x,
    y: command.y,
    space: command.space,
    ...(command.originX === undefined ? {} : { originX: command.originX }),
    ...(command.originY === undefined ? {} : { originY: command.originY }),
  });
  if (
    command.expectedTargetToken !== undefined &&
    command.expectedTargetToken !== resolution.targetToken
  ) {
    throw new PageControlError("STALE_TARGET", "审批后坐标命中目标已变化，请重新截图并重试");
  }
  if (command.expectedTargetToken === undefined && resolution.risk === "page-commit") {
    throw new PageControlError(
      "PERMISSION_DENIED",
      "该坐标点击可能提交表单或产生不可撤销操作，需要用户批准后执行",
    );
  }
  const pointer = host.getOperationPointer();
  if (pointer) {
    pointer.moveTo(clientX, clientY, { action: "点击", activate: true });
    pointer.highlightElement(target, "点击");
    pointer.pulse();
  } else {
    host.showOperationPointer(target, "点击", true, { x: clientX, y: clientY });
  }
  await host.dwellForDemoPointer(operationSignal);
  const originalLink = target.closest("a[href]") as HTMLAnchorElement | null;
  const originalHref = originalLink?.href ?? "";
  try {
    const latest = resolveClickAtTarget(host, {
      type: "resolveClickAt",
      x: command.x,
      y: command.y,
      space: command.space,
      ...(command.originX === undefined ? {} : { originX: command.originX }),
      ...(command.originY === undefined ? {} : { originY: command.originY }),
    });
    if (
      latest.target !== target ||
      latest.actionTarget !== actionTarget ||
      target.closest("a[href]") !== originalLink ||
      (originalLink?.href ?? "") !== originalHref
    ) {
      throw new PageControlError("STALE_TARGET", "点击前坐标命中目标已变化，请重新截图并重试");
    }
    if (actionTarget instanceof HTMLElement) actionTarget.focus();
    const focused = resolveClickAtTarget(host, {
      type: "resolveClickAt",
      x: command.x,
      y: command.y,
      space: command.space,
      ...(command.originX === undefined ? {} : { originX: command.originX }),
      ...(command.originY === undefined ? {} : { originY: command.originY }),
    });
    if (
      focused.target !== target ||
      focused.actionTarget !== actionTarget ||
      target.closest("a[href]") !== originalLink ||
      (originalLink?.href ?? "") !== originalHref
    ) {
      throw new PageControlError("STALE_TARGET", "聚焦后坐标命中目标已变化，请重新截图并重试");
    }
    const outcome = await observeElementClickEffect(
      host.document,
      host.network,
      target,
      () => clickElementAt(actionTarget, clientX, clientY, command),
      resolution.hit,
      mayNavigateCurrentTab(actionTarget, command),
    );
    const view = host.document.defaultView;
    const vw = Math.max(1, view?.innerWidth ?? host.document.documentElement?.clientWidth ?? 1280);
    const vh = Math.max(1, view?.innerHeight ?? host.document.documentElement?.clientHeight ?? 720);
    const isCanvasTarget = target.tagName.toUpperCase() === "CANVAS";
    if (isCanvasTarget) {
      const crect = target.getBoundingClientRect();
      if (crect.width > 0 && crect.height > 0) {
        outcome.canvasBounds = {
          left: Number((Math.max(0, crect.left) / vw).toFixed(3)),
          top: Number((Math.max(0, crect.top) / vh).toFixed(3)),
          right: Number((Math.min(vw, crect.right) / vw).toFixed(3)),
          bottom: Number((Math.min(vh, crect.bottom) / vh).toFixed(3)),
        };
      }
    }
    if (!outcome.verified && !isCanvasTarget) {
      const nearby = host.findNearbyInteractiveCandidates(clientX, clientY, 80);
      const top = nearby[0];
      if (top) {
        outcome.nearbyInteractive = nearby;
        const idxPart = top.idx !== undefined ? `click_element({ idx: ${top.idx} })` : "";
        outcome.hint = `落点未触发预期变化，附近 ${top.distPx}px 处有可点击目标 [${top.idx ?? "?"}] "${top.label}" (normalized x=${top.x}, y=${top.y})；建议改用 ${idxPart || `click_at({ x: ${top.x}, y: ${top.y}, space: "normalized" })`}。`;
      }
    }
    return outcome;
  } finally {
    host.hideOperationPointer();
  }
}
