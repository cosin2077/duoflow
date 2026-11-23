import {
  type AgentSessionSnapshot,
  type CanonicalMessage,
  type UserInputCommand,
  type UserInputField,
  type UserInputRequest,
  type UserInputValues,
  userInputValueText,
  validateUserInputValues,
} from "@web-assist/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { resolveUserPasswordTarget } from "../../content/password-target";
import { createChromeRpcClient, RpcClientError } from "../../platform/messaging/client";
import {
  executeProtectedFieldFill,
  fillProtectedFieldsInTab,
  type ProtectedFieldFillEntry,
} from "../../platform/protected-fill";
import { ProtectedPasswordField } from "./ProtectedPasswordField";

export type UserInputChange = (snapshot: AgentSessionSnapshot) => void;
function isExtensionSurface(): boolean {
  return location.protocol === "chrome-extension:";
}
function canDirectFillFromExtension(request: UserInputRequest): boolean {
  return (
    isExtensionSurface() &&
    request.target?.tabId !== undefined &&
    Boolean(request.target.url) &&
    Boolean(request.target.documentId) &&
    typeof chrome !== "undefined" &&
    typeof chrome.tabs?.sendMessage === "function"
  );
}
function passwordFillUnavailable(request: UserInputRequest): boolean {
  return isExtensionSurface() && !canDirectFillFromExtension(request);
}
const PASSWORD_SURFACE_UNAVAILABLE =
  "当前无法直接连接目标网页完成密码填写，请确认目标网页仍处于打开状态后重试。";
function targetForPassword(request: UserInputRequest, field: UserInputField): HTMLInputElement {
  if (!request.target?.url || location.href !== request.target.url || !field.target)
    throw new Error("密码目标页面已变化，请重新提问");
  return resolveUserPasswordTarget(document, field.target.selector);
}
function defaultValues(r: UserInputRequest): UserInputValues {
  return {
    ...Object.fromEntries(
      r.spec.fields.flatMap((f) =>
        f.default !== undefined && f.type !== "password" ? [[f.id, f.default]] : [],
      ),
    ),
    ...r.values,
  };
}
async function copyText(text: string): Promise<void> {
  try {
    if (!navigator.clipboard) throw new Error("Clipboard API is unavailable");
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    try {
      if (!document.execCommand("copy")) throw new Error("Clipboard fallback failed");
    } finally {
      textarea.remove();
    }
  }
}
export function UserInputCard({
  message,
  onChange,
}: {
  message: CanonicalMessage;
  onChange?: UserInputChange | undefined;
}) {
  const original = message.userInput;
  if (!original) throw new Error("Missing interaction request");
  const [request, setRequest] = useState(original),
    [values, setValues] = useState<UserInputValues>(() => defaultValues(original));
  const [errors, setErrors] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false),
    [needsResume, setNeedsResume] = useState(false);
  const lock = useRef(false),
    passwordInputs = useRef(new Map<string, HTMLInputElement>()),
    latest = useRef(original),
    draftQueue = useRef(Promise.resolve()),
    locallyChanged = useRef(false),
    formRef = useRef<HTMLFormElement>(null),
    id = useId();
  const valuesRef = useRef(values);
  const persistRef = useRef<() => void>(() => undefined);
  const storedValidation = useRef<
    | {
        key: string;
        result: ReturnType<typeof validateUserInputValues>;
      }
    | undefined
  >(undefined);
  valuesRef.current = values;
  useEffect(() => {
    if (
      original.id === latest.current.id &&
      (original.revision < latest.current.revision ||
        (original.revision === latest.current.revision &&
          original.status === latest.current.status &&
          original.resumedRunId === latest.current.resumedRunId))
    ) {
      return;
    }
    latest.current = original;
    setRequest(original);
    if (original.kind === "card" && !locallyChanged.current) setValues(defaultValues(original));
    if (!["pending", "filling"].includes(original.status)) {
      passwordInputs.current.forEach((input) => {
        input.value = "";
      });
    }
  }, [original]);
  useEffect(() => {
    if (request.status !== "submitted") {
      setNeedsResume(false);
      return;
    }
    if (!request.resumedRunId) {
      setNeedsResume(true);
      return;
    }
    let current = true;
    void createChromeRpcClient()
      .call<AgentSessionSnapshot>("agent.get", { runId: request.resumedRunId })
      .then((snapshot) => {
        if (current) setNeedsResume(snapshot.run.status === "created");
      })
      .catch(() => {
        if (current) setNeedsResume(true);
      });
    return () => {
      current = false;
    };
  }, [request]);
  const pending = request.status === "pending",
    filling = request.status === "filling",
    remoteProtectedFill = canDirectFillFromExtension(request),
    passwordBlocked = passwordFillUnavailable(request);
  const card = "tabs" in request.spec ? request.spec : undefined;
  const active = card?.tabs.find((t) => t.id === request.activeTab);
  const content = request.contents[request.activeTab] ?? active?.content ?? card?.content ?? "";
  const accept = (snapshot: AgentSessionSnapshot) => {
    const r = snapshot.messages.find((m) => m.id === message.id)?.userInput;
    if (r) {
      const normalized = validateUserInputValues(
        r.spec.fields.filter((f) => f.type !== "password"),
        valuesRef.current,
        true,
      );
      if (normalized.ok && JSON.stringify(normalized.values) === JSON.stringify(r.values))
        locallyChanged.current = false;
      latest.current = r;
      setRequest(r);
    }
    onChange?.(snapshot);
    return r;
  };
  const send = async (command: UserInputCommand, current = latest.current) => {
    const snapshot = await createChromeRpcClient().call<AgentSessionSnapshot>(
      "agent.user-input.respond",
      { runId: current.runId, messageId: message.id, revision: current.revision, command },
    );
    return accept(snapshot) ?? current;
  };
  const draftTimer = useRef<number | undefined>(undefined);
  const cancelDraftTimer = () => {
    if (draftTimer.current !== undefined) {
      window.clearTimeout(draftTimer.current);
      draftTimer.current = undefined;
    }
  };
  const act = async (command: UserInputCommand) => {
    if (lock.current) return;
    cancelDraftTimer();
    lock.current = true;
    setBusy(true);
    setErrors({});
    try {
      await draftQueue.current;
      const r = await send(command);
      if (
        command.type === "action" &&
        card?.actions.find((a) => a.id === command.id)?.type === "reset"
      ) {
        passwordInputs.current.forEach((input) => {
          input.value = "";
        });
        locallyChanged.current = false;
        setValues(defaultValues(r));
      }
    } catch (error) {
      setErrors({ form: error instanceof Error ? error.message : "无法保存组件，请重试" });
      if (error instanceof RpcClientError && error.details?.fields)
        setErrors(error.details.fields as Record<string, string>);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const submit = async (actionId?: string) => {
    if (lock.current) return;
    cancelDraftTimer();
    const checked = validateUserInputValues(
      request.spec.fields.filter((f) => f.type !== "password"),
      values,
    );
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    lock.current = true;
    setBusy(true);
    setErrors({});
    const secrets = new Map<string, { value: string; target: HTMLInputElement }>();
    const remoteSecrets: ProtectedFieldFillEntry[] = [];
    let current = latest.current;
    try {
      await draftQueue.current;
      current = latest.current;
      const useRemoteFill = canDirectFillFromExtension(current);
      for (const field of request.spec.fields.filter((f) => f.type === "password")) {
        const input = passwordInputs.current.get(field.id);
        const value = input instanceof HTMLInputElement ? input.value : "";
        const required = filling ? request.passwordStatus[field.id]?.provided : field.required;
        if (!value) {
          if (required)
            throw new Error(
              passwordFillUnavailable(current)
                ? PASSWORD_SURFACE_UNAVAILABLE
                : `请填写${field.label}`,
            );
          continue;
        }
        if (value.length > (field.maxLength ?? 4096)) throw new Error(`${field.label}超过长度限制`);
        if (useRemoteFill) {
          if (!field.target?.selector || !current.target?.url) {
            throw new Error("密码目标页面已变化，请重新提问");
          }
          remoteSecrets.push({ fieldId: field.id, selector: field.target.selector, value });
        } else {
          const target = targetForPassword(request, field);
          if ([...secrets.values()].some((s) => s.target === target))
            throw new Error("多个密码字段不能填写同一目标");
          secrets.set(field.id, { value, target });
        }
      }
      const providedIds = useRemoteFill
        ? remoteSecrets.map((entry) => entry.fieldId)
        : [...secrets.keys()];
      current = await send({
        type: "submit",
        values: checked.values,
        provided: providedIds,
        ...(actionId ? { actionId } : {}),
      });
      if (current.status === "filling") {
        if (useRemoteFill) {
          if (!current.target) throw new Error("密码目标页面已变化，请重新提问");
          const filled = await fillProtectedFieldsInTab(current.target, remoteSecrets);
          await send({ type: "filled", filled }, current);
        } else {
          const entries: ProtectedFieldFillEntry[] = [];
          for (const [fieldId, secret] of secrets) {
            const field = current.spec.fields.find((f) => f.id === fieldId);
            if (!field?.target?.selector || targetForPassword(current, field) !== secret.target)
              throw new Error("密码目标在提交期间发生变化");
            entries.push({ fieldId, selector: field.target.selector, value: secret.value });
          }
          const result = executeProtectedFieldFill(document, current.target?.url ?? "", entries);
          for (const item of entries) item.value = "";
          if (!result.ok) throw new Error(result.error);
          await send({ type: "filled", filled: result.filled }, current);
        }
      }
    } catch (error) {
      setErrors({ form: error instanceof Error ? error.message : "提交失败，请重试" });
      try {
        accept(
          await createChromeRpcClient().call<AgentSessionSnapshot>("agent.get", {
            runId: request.runId,
          }),
        );
      } catch {
        /* Preserve local controls when the background cannot be refreshed. */
      }
    } finally {
      secrets.clear();
      for (const item of remoteSecrets) item.value = "";
      remoteSecrets.length = 0;
      passwordInputs.current.forEach((input) => {
        input.value = "";
      });
      lock.current = false;
      setBusy(false);
    }
  };
  const change = (field: UserInputField, value: UserInputValues[string]) => {
    locallyChanged.current = true;
    setValues((v) => ({ ...v, [field.id]: value }));
  };
  const persist = () => {
    if (lock.current) return;
    if (request.kind === "card" && pending && onChange && locallyChanged.current) {
      const draft = values;
      draftQueue.current = draftQueue.current
        .catch(() => undefined)
        .then(async () => {
          if (latest.current.status !== "pending") return;
          await send({ type: "draft", values: draft });
        })
        .catch((error) =>
          setErrors({ form: error instanceof Error ? error.message : "草稿保存失败" }),
        );
    }
  };
  persistRef.current = persist;
  useEffect(() => {
    if (request.kind !== "card" || !pending || !onChange) return;
    const ordinary = request.spec.fields.filter((f) => f.type !== "password");
    const draft = validateUserInputValues(ordinary, values, true);
    if (!draft.ok) return;
    // The stored side only changes when the request does, so its O(fields) validation is cached
    // across keystrokes instead of re-running on every one of them.
    const storedKey = `${request.revision}:${JSON.stringify(latest.current.values)}`;
    const cached = storedValidation.current;
    const stored =
      cached?.key === storedKey
        ? cached.result
        : validateUserInputValues(ordinary, latest.current.values, true);
    storedValidation.current = { key: storedKey, result: stored };
    if (stored.ok && JSON.stringify(draft.values) === JSON.stringify(stored.values)) return;
    // Longer than a keystroke: the draft RPC returns a whole AgentSessionSnapshot per call.
    const clearTimer = () => {
      if (draftTimer.current !== undefined) {
        window.clearTimeout(draftTimer.current);
        draftTimer.current = undefined;
      }
    };
    clearTimer();
    draftTimer.current = window.setTimeout(() => {
      draftTimer.current = undefined;
      persistRef.current();
    }, 500);
    return clearTimer;
  }, [values, pending, onChange, request.kind, request.revision, request.spec.fields]);
  const disabled = busy || (!pending && !filling) || !onChange;
  return (
    <section className="wa-user-input-card" aria-label={request.spec.title}>
      <h3>{request.spec.title}</h3>
      {request.spec.description ? <p>{request.spec.description}</p> : null}
      {!pending && !filling ? (
        <>
          <p role="status">
            {request.status === "submitted"
              ? "已提交"
              : request.status === "cancelled"
                ? "已取消"
                : "已失效"}
          </p>
          <dl className="wa-user-input-summary">
            {request.spec.fields.map((field) => {
              const value = request.values[field.id],
                password = request.passwordStatus[field.id];
              const text =
                field.type === "password"
                  ? password?.provided
                    ? password.filled
                      ? "已填写"
                      : "填写待确认"
                    : "未提供"
                  : field.options
                    ? (Array.isArray(value) ? value : [value])
                        .flatMap((v) => field.options?.find((o) => o.value === v)?.label ?? [])
                        .join("、")
                    : userInputValueText(value);
              return (
                <div key={field.id}>
                  <dt>{field.label}</dt>
                  <dd>{text || "未填写"}</dd>
                </div>
              );
            })}
          </dl>
          {request.status === "submitted" && needsResume ? (
            <button
              type="button"
              disabled={busy || !onChange}
              onClick={(e) => {
                if (e.isTrusted) void act({ type: "resume" });
              }}
            >
              继续任务
            </button>
          ) : null}
        </>
      ) : null}
      {pending || filling ? (
        <form
          ref={formRef}
          onChangeCapture={(e) => {
            if (!e.isTrusted) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
          }}
          onKeyDown={(e) => {
            // An IME confirms its candidate with the same Enter keystroke. Submitting on it would
            // send a half-typed answer that cannot be recalled once status turns "submitted".
            // keyCode 229 covers engines that report isComposing as false mid-composition.
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (!e.isTrusted || e.key !== "Enter" || e.defaultPrevented) return;
            const node = e.target;
            if (
              (node instanceof HTMLInputElement && !["checkbox", "radio"].includes(node.type)) ||
              (node instanceof HTMLElement && node.dataset.passwordField)
            ) {
              e.preventDefault();
              void submit();
            }
          }}
        >
          {card?.tabs.length ? (
            <div role="tablist" aria-label={`${request.spec.title}分类`}>
              {card.tabs.map((tab, index) => (
                <button
                  type="button"
                  role="tab"
                  id={`${id}-tab-${tab.id}`}
                  aria-controls={`${id}-panel`}
                  aria-selected={request.activeTab === tab.id}
                  tabIndex={request.activeTab === tab.id ? 0 : -1}
                  key={tab.id}
                  disabled={disabled || filling}
                  onClick={(e) => {
                    if (e.isTrusted) void act({ type: "tab", id: tab.id });
                  }}
                  onKeyDown={(e) => {
                    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
                    if (!e.isTrusted || !keys.includes(e.key)) return;
                    e.preventDefault();
                    const i =
                      e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? card.tabs.length - 1
                          : (index + (e.key === "ArrowRight" ? 1 : -1) + card.tabs.length) %
                            card.tabs.length;
                    const next = card.tabs[i];
                    if (next) {
                      void act({ type: "tab", id: next.id });
                      e.currentTarget.parentElement
                        ?.querySelectorAll<HTMLButtonElement>("button")
                        [i]?.focus();
                    }
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          ) : null}
          {card?.tabs.length ? (
            <div
              id={`${id}-panel`}
              role="tabpanel"
              aria-labelledby={active ? `${id}-tab-${active.id}` : undefined}
              className="wa-user-input-content"
            >
              {content}
            </div>
          ) : card ? (
            <p className="wa-user-input-content">{content}</p>
          ) : null}
          <fieldset disabled={disabled}>
            <legend className="wa-sr-only">填写答案</legend>
            {request.spec.fields.map((field) => {
              const key = `${id}-${field.id}`,
                value = values[field.id];
              return (
                <div className="wa-user-input-field" key={field.id}>
                  <label htmlFor={key}>
                    {field.label}
                    {field.required ? " *" : ""}
                  </label>
                  {field.description ? <small>{field.description}</small> : null}
                  {field.type === "single_select" ? (
                    <fieldset>
                      <legend className="wa-sr-only">{field.label}</legend>
                      {field.options?.map((o) => (
                        <label key={o.value}>
                          <input
                            type="radio"
                            name={key}
                            checked={value === o.value}
                            onChange={() => change(field, o.value)}
                            onBlur={persist}
                          />
                          {o.label}
                          {o.description ? <small>{o.description}</small> : null}
                        </label>
                      ))}
                    </fieldset>
                  ) : field.type === "multi_select" ? (
                    <fieldset>
                      <legend>{field.label}</legend>
                      {field.options?.map((o) => (
                        <label key={o.value}>
                          <input
                            type="checkbox"
                            checked={Array.isArray(value) && value.includes(o.value)}
                            onChange={(e) => {
                              const selected = Array.isArray(value) ? value : [];
                              change(
                                field,
                                e.target.checked
                                  ? [...selected, o.value]
                                  : selected.filter((v) => v !== o.value),
                              );
                            }}
                            onBlur={persist}
                          />
                          {o.label}
                          {o.description ? <small>{o.description}</small> : null}
                        </label>
                      ))}
                    </fieldset>
                  ) : field.type === "boolean" ? (
                    <fieldset>
                      <legend className="wa-sr-only">{field.label}</legend>
                      {[true, false].map((option) => (
                        <label key={String(option)}>
                          <input
                            type="radio"
                            name={key}
                            checked={value === option}
                            onChange={() => change(field, option)}
                            onBlur={persist}
                          />
                          {option ? "是" : "否"}
                        </label>
                      ))}
                    </fieldset>
                  ) : field.type === "textarea" ? (
                    <textarea
                      id={key}
                      value={String(value ?? "")}
                      placeholder={field.placeholder}
                      maxLength={field.maxLength ?? 4096}
                      onChange={(e) => change(field, e.target.value)}
                      onBlur={persist}
                    />
                  ) : field.type === "password" ? (
                    passwordBlocked ? (
                      <p role="status">{PASSWORD_SURFACE_UNAVAILABLE}</p>
                    ) : (
                      <>
                        <ProtectedPasswordField
                          id={key}
                          label={field.label}
                          fieldId={field.id}
                          disabled={disabled}
                          maxLength={field.maxLength ?? 4096}
                          onReady={(input) => {
                            if (input) passwordInputs.current.set(field.id, input);
                            else passwordInputs.current.delete(field.id);
                          }}
                        />
                        <small>
                          仅直填目标网页 {new URL(request.target?.url ?? "about:blank").origin} ·{" "}
                          {field.target?.selector}；不经过模型、不落盘保存。
                          {remoteProtectedFill &&
                          request.target?.tabId !== undefined &&
                          typeof chrome !== "undefined" &&
                          chrome.tabs?.update ? (
                            <>
                              {" "}
                              <button
                                type="button"
                                className="wa-link-button"
                                onClick={() => {
                                  const target = request.target;
                                  if (!target) return;
                                  if (target.windowId !== undefined && chrome.windows?.update) {
                                    void chrome.windows
                                      .update(target.windowId, { focused: true })
                                      .catch(() => undefined);
                                  }
                                  void chrome.tabs
                                    .update(target.tabId, { active: true })
                                    .catch(() => undefined);
                                }}
                              >
                                去目标页填写
                              </button>
                            </>
                          ) : null}
                        </small>
                      </>
                    )
                  ) : (
                    <input
                      id={key}
                      type={field.type}
                      value={value == null ? "" : String(value)}
                      placeholder={field.placeholder}
                      maxLength={field.maxLength ?? 4096}
                      min={field.min}
                      max={field.max}
                      step={field.type === "number" ? "any" : undefined}
                      onChange={(e) =>
                        change(
                          field,
                          field.type === "number" && e.target.value !== ""
                            ? Number(e.target.value)
                            : e.target.value,
                        )
                      }
                      onBlur={persist}
                    />
                  )}
                  {errors[field.id] ? <small role="alert">{errors[field.id]}</small> : null}
                </div>
              );
            })}
          </fieldset>
          <div className="wa-user-input-actions">
            {!filling
              ? card?.actions.map((a) => (
                  <button
                    type="button"
                    key={a.id}
                    disabled={disabled}
                    onClick={(e) => {
                      if (!e.isTrusted) return;
                      if (a.type === "submit") void submit(a.id);
                      else if (a.type === "copy")
                        void copyText(
                          a.source ? userInputValueText(values[a.source]) : (a.text ?? content),
                        ).catch(() => setErrors({ form: "复制失败" }));
                      else void act({ type: "action", id: a.id });
                    }}
                  >
                    {a.label}
                  </button>
                ))
              : null}
            {filling || !card?.actions.some((a) => a.type === "submit") ? (
              <button
                type="button"
                disabled={disabled}
                onClick={(e) => {
                  if (e.isTrusted) void submit();
                }}
              >
                {filling ? "重新填写并继续" : "提交并继续"}
              </button>
            ) : null}
            {pending || filling ? (
              <button
                type="button"
                disabled={disabled}
                onClick={(e) => {
                  if (e.isTrusted) void act({ type: "cancel" });
                }}
              >
                取消
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
      {errors.form ? <p role="alert">{errors.form}</p> : null}
    </section>
  );
}
