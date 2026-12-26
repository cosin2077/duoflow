import {
  type BatchActionsCommand,
  type ClickCommand,
  type InputCommand,
  PageControlError,
  type PointerEffect,
} from "../features/page-control/types";
import { startCausalDeltaCapture } from "./action-causal-delta";
import { checkElement, hoverElement, pressElementKey, selectElementOptions } from "./dom-actions";
import {
  abortError,
  type BatchActionsOutcome,
  type BatchStepReceipt,
  type ClickOutcome,
  editableIframeTarget,
  elementDisplayLabel,
  keyTargetRisk,
} from "./executor-dom-helpers";
import type { HumanTakeoverGuard } from "./human-takeover-guard";
import type { NetworkObserver } from "./network-observer";
import type { AgentOperationPointer } from "./operation-pointer";
import { fieldValue, isSensitiveField } from "./redaction";

export interface BatchActionsHost {
  document: Document;
  network: NetworkObserver;
  humanTakeoverGuard: HumanTakeoverGuard | undefined;
  operationSignal(signal?: AbortSignal): AbortSignal;
  input(command: InputCommand): Promise<void>;
  click(command: ClickCommand, signal?: AbortSignal): Promise<ClickOutcome>;
  execute(input: unknown, signal?: AbortSignal): Promise<unknown>;
  resolve(index: number, revision?: number): Element;
  resolveActiveInputTarget(): Element;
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
}

export async function runBatchActions(
  host: BatchActionsHost,
  command: BatchActionsCommand,
  signal?: AbortSignal,
): Promise<BatchActionsOutcome> {
  const operationSignal = host.operationSignal(signal);
  if (operationSignal.aborted) throw abortError(operationSignal);
  const initialUrl = host.document.location.href;
  const batchNetCursor = host.network.cursor();
  const causalCapture = startCausalDeltaCapture(host.document, host.network, {
    maxLifetimeMs: 30_000,
  });
  const steps: BatchStepReceipt[] = [];
  let completedCount = 0;
  let sawSettlingAction = false;
  let stoppedReason: "url_changed" | undefined;

  try {
    for (let index = 0; index < command.steps.length; index += 1) {
      if (operationSignal.aborted) throw abortError(operationSignal);
      await host.humanTakeoverGuard?.waitIfPaused(operationSignal);
      if (index > 0 && command.stopOnUrlChange && host.document.location.href !== initialUrl) {
        stoppedReason = "url_changed";
        break;
      }
      const step = command.steps[index];
      if (!step) continue;
      const stepRevision =
        "revision" in step && step.revision !== undefined ? step.revision : command.revision;

      try {
        if (step.action === "input") {
          await host.input({
            ...(step.idx === undefined ? {} : { index: step.idx }),
            ...(stepRevision === undefined ? {} : { revision: stepRevision }),
            value: step.text,
            ...(step.mode === undefined ? {} : { mode: step.mode }),
            allowSensitive: command.allowSensitive ?? true,
          });
          let label: string | undefined;
          let readback: { value: string; length: number } | undefined;
          let rawValue: string | undefined;
          try {
            const el =
              step.idx === undefined
                ? host.resolveActiveInputTarget()
                : host.resolve(step.idx, stepRevision);
            label = elementDisplayLabel(el);
            const iframeEditable = editableIframeTarget(el);
            const readableTarget = iframeEditable ?? el;
            if (!isSensitiveField(readableTarget)) {
              const raw = iframeEditable
                ? (iframeEditable.innerText || iframeEditable.textContent || "").trim()
                : fieldValue(el);
              if (typeof raw === "string") {
                rawValue = raw;
                readback = {
                  value: raw.length > 500 ? `${raw.slice(0, 500)}…` : raw,
                  length: raw.length,
                };
              }
            }
          } catch {
            label = undefined;
          }
          if (
            step.expectValue !== undefined &&
            rawValue !== undefined &&
            rawValue !== step.expectValue
          ) {
            throw new PageControlError(
              "STALE_TARGET",
              `输入回读不匹配: 期望 "${step.expectValue}"，实际 "${rawValue.slice(0, 80)}"`,
            );
          }
          steps.push({
            index,
            action: "input",
            ok: true,
            ...(label ? { label } : {}),
            ...(readback ? readback : {}),
          });
        } else if (step.action === "select") {
          sawSettlingAction = true;
          const target = host.resolve(step.idx, stepRevision);
          host.showOperationPointer(target, "选择");
          let outcome: ReturnType<typeof selectElementOptions>;
          try {
            outcome = selectElementOptions(target, step.values);
          } finally {
            host.hideOperationPointer();
          }
          steps.push({
            index,
            action: "select",
            ok: true,
            selected: outcome.selected,
            selectedLabels: outcome.selectedLabels,
            ...(outcome.multiple ? { multiple: true } : {}),
          });
        } else if (step.action === "check") {
          sawSettlingAction = true;
          const target = host.resolve(step.idx, stepRevision);
          host.showOperationPointer(target, step.checked ? "勾选" : "切换", true);
          let checked = false;
          try {
            checked = checkElement(target, step.checked);
          } finally {
            host.hideOperationPointer();
          }
          steps.push({ index, action: "check", ok: true, checked });
        } else if (step.action === "click") {
          sawSettlingAction = true;
          const outcome = await host.click(
            {
              index: step.idx,
              ...(stepRevision === undefined ? {} : { revision: stepRevision }),
              button: step.button,
              clickCount: step.clickCount,
              modifiers: step.modifiers,
              commitApproved: command.commitApproved === true,
            },
            operationSignal,
          );
          steps.push({
            index,
            action: "click",
            ok: true,
            ...(outcome.label ? { label: outcome.label } : {}),
            verified: outcome.verified,
          });
        } else if (step.action === "pressKey") {
          sawSettlingAction = true;
          const target =
            step.idx === undefined
              ? (host.document.activeElement ?? host.document.body)
              : host.resolve(step.idx, stepRevision);
          if (
            !command.commitApproved &&
            keyTargetRisk(target, step.key, step.modifiers) === "page-commit"
          ) {
            throw new PageControlError(
              "PERMISSION_DENIED",
              "该按键可能提交表单或发送内容，需要用户批准后执行",
            );
          }
          const keyCombo = step.modifiers.length
            ? `${step.modifiers.map((mod) => mod.toUpperCase()).join("+")}+${step.key}`
            : step.key;
          const keyLabel = `⌨ ${keyCombo}`;
          if (step.idx !== undefined) {
            host.showOperationPointer(target, keyLabel, true, undefined, "key", keyCombo);
          } else {
            const pointer = host.getOperationPointer();
            pointer?.setAction(keyLabel, { effect: "key", detail: keyCombo });
            pointer?.pulse("key", keyCombo);
          }
          try {
            pressElementKey(target, step.key, step.modifiers);
          } finally {
            host.hideOperationPointer();
          }
          steps.push({ index, action: "pressKey", ok: true, pressed: step.key });
        } else if (step.action === "hover") {
          const target = host.resolve(step.idx, stepRevision);
          host.showOperationPointer(target, "悬停");
          try {
            hoverElement(target);
          } finally {
            host.hideOperationPointer();
          }
          steps.push({ index, action: "hover", ok: true });
        } else if (step.action === "scroll") {
          await host.execute(
            {
              type: "scroll",
              ...(step.idx === undefined ? {} : { index: step.idx }),
              ...(stepRevision === undefined ? {} : { revision: stepRevision }),
              ...(step.direction === undefined ? {} : { direction: step.direction }),
              x: step.x ?? 0,
              y: step.y ?? 0,
            },
            operationSignal,
          );
          steps.push({ index, action: "scroll", ok: true });
        } else if (step.action === "wait") {
          sawSettlingAction = true;
          await host.execute({ type: "wait", milliseconds: step.ms }, operationSignal);
          steps.push({ index, action: "wait", ok: true, elapsed: step.ms });
        } else if (step.action === "waitFor") {
          const waited = (await host.execute(
            {
              type: "waitFor",
              selector: step.selector,
              state: step.state,
              timeout: step.timeoutMs,
              poll: 100,
            },
            operationSignal,
          )) as { matched: boolean; state: string; elapsed: number };
          if (!waited.matched) {
            throw new Error(`等待选择器 ${step.selector} (${step.state}) 超时`);
          }
          steps.push({ index, action: "waitFor", ok: true, elapsed: waited.elapsed });
        } else if (step.action === "waitNetwork") {
          const matched = await host.network.waitForNetworkMatch({
            sinceOrder: batchNetCursor,
            ...(step.urlIncludes === undefined ? {} : { urlIncludes: step.urlIncludes }),
            ...(step.method === undefined ? {} : { method: step.method }),
            ...(step.statusMin === undefined ? {} : { statusMin: step.statusMin }),
            ...(step.statusMax === undefined ? {} : { statusMax: step.statusMax }),
            timeoutMs: step.timeoutMs,
            signal: operationSignal,
          });
          if (!matched.matched) {
            throw new Error(`等待网络请求${step.urlIncludes ? ` (${step.urlIncludes})` : ""}超时`);
          }
          steps.push({
            index,
            action: "waitNetwork",
            ok: true,
            elapsed: matched.elapsedMs,
            ...(matched.entry?.status !== undefined ? { status: matched.entry.status } : {}),
          });
        }
        completedCount += 1;
      } catch (error) {
        // Security/permission errors and aborts must always fail closed instead of being swallowed.
        if (
          (error instanceof PageControlError && error.code === "PERMISSION_DENIED") ||
          operationSignal.aborted
        ) {
          causalCapture.dispose();
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        steps.push({ index, action: step.action, ok: false, error: message });
        if (command.onError === "abort") {
          const causalDelta = await causalCapture.collect(
            sawSettlingAction ? Math.min(command.settleMs, 240) : 0,
          );
          return {
            ok: false,
            completedCount,
            totalSteps: command.steps.length,
            failedStepIndex: index,
            failedAction: step.action,
            error: message,
            steps,
            causalDelta,
          };
        }
      }
    }

    const causalDelta = await causalCapture.collect(sawSettlingAction ? command.settleMs : 0);
    return {
      ok: true,
      completedCount,
      totalSteps: command.steps.length,
      ...(stoppedReason ? { stoppedReason } : {}),
      steps,
      causalDelta,
    };
  } catch (error) {
    causalCapture.dispose();
    throw error;
  }
}
