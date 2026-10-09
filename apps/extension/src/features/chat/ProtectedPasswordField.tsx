import { useLayoutEffect, useRef } from "react";

/** The content world's private reference is the only reader of this control. */
export function ProtectedPasswordField({
  id,
  label,
  fieldId,
  maxLength,
  disabled,
  onReady,
}: {
  id: string;
  label: string;
  fieldId: string;
  maxLength: number;
  disabled: boolean;
  onReady(input: HTMLInputElement | undefined): void;
}) {
  const host = useRef<HTMLSpanElement>(null),
    root = useRef<ShadowRoot>(null),
    input = useRef<HTMLInputElement>(null),
    disabledRef = useRef(disabled),
    ready = useRef(onReady);
  disabledRef.current = disabled;
  ready.current = onReady;
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    const shadow = root.current ?? node.attachShadow({ mode: "closed", delegatesFocus: true });
    root.current = shadow;
    const style = document.createElement("style");
    style.textContent =
      ":host{display:block;min-height:38px}input{width:100%;min-height:38px;box-sizing:border-box;padding:8px;border:1px solid var(--wa-line,#e2e4ee);border-radius:7px;background:var(--wa-paper,#fff);color:var(--wa-ink,#202439);font:inherit}input:focus-visible{outline:2px solid var(--wa-accent,#5747ee);outline-offset:1px}";
    const control = document.createElement("input");
    control.type = "password";
    control.autocomplete = "off";
    control.setAttribute("aria-label", label);
    input.current = control;
    control.maxLength = maxLength;
    control.disabled = disabledRef.current;
    shadow.replaceChildren(style, control);
    ready.current(control);
    return () => {
      control.value = "";
      ready.current(undefined);
      input.current = null;
      shadow.replaceChildren();
    };
  }, [label, maxLength]);
  useLayoutEffect(() => {
    if (input.current) input.current.disabled = disabled;
  }, [disabled]);
  return <span ref={host} id={id} data-password-field={fieldId} tabIndex={disabled ? -1 : 0} />;
}
