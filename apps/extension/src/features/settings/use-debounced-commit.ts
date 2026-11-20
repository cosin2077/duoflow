import { useCallback, useEffect, useRef, useState } from "react";

const DEFAULT_DELAY_MS = 500;

function sameCommittedValue<T>(left: T, right: T): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

export function useDebouncedCommit<T>({
  value,
  onCommit,
  isValid = () => true,
  delayMs = DEFAULT_DELAY_MS,
  resetSignal,
}: {
  value: T;
  onCommit(value: T): void;
  isValid?(value: T): boolean;
  delayMs?: number;
  resetSignal?: number | undefined;
}) {
  const [draft, setDraftState] = useState(value);
  const draftRef = useRef(value);
  const valueRef = useRef(value);
  const commitRef = useRef(onCommit);
  const validRef = useRef(isValid);
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);
  valueRef.current = value;

  useEffect(() => {
    commitRef.current = onCommit;
    validRef.current = isValid;
  }, [isValid, onCommit]);

  useEffect(() => {
    if (dirtyRef.current) return;
    draftRef.current = value;
    setDraftState(value);
  }, [value]);

  useEffect(() => {
    if (resetSignal === undefined) return;
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    timerRef.current = undefined;
    dirtyRef.current = false;
    draftRef.current = valueRef.current;
    setDraftState(valueRef.current);
  }, [resetSignal]);

  // Leaving the section (or closing the panel) inside the debounce window used to
  // drop the last keystrokes: the timer was cleared but nothing committed.
  useEffect(
    () => () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
      if (!dirtyRef.current) return;
      const pending = draftRef.current;
      dirtyRef.current = false;
      if (!validRef.current(pending)) return;
      commitRef.current(pending);
    },
    [],
  );

  const commit = useCallback((next: T) => {
    if (!validRef.current(next)) return false;
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    timerRef.current = undefined;
    dirtyRef.current = false;
    commitRef.current(next);
    return true;
  }, []);

  const setDraft = useCallback(
    (next: T) => {
      // Same value as the saved snapshot is not an edit. An empty default can
      // otherwise stick as dirty and ignore the settings that load a moment later.
      if (sameCommittedValue(next, valueRef.current)) {
        dirtyRef.current = false;
        draftRef.current = next;
        setDraftState(next);
        if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
        timerRef.current = undefined;
        return;
      }
      draftRef.current = next;
      dirtyRef.current = true;
      setDraftState(next);
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
      if (!validRef.current(next)) return;
      timerRef.current = window.setTimeout(() => commit(next), delayMs);
    },
    [commit, delayMs],
  );

  const flush = useCallback(() => (dirtyRef.current ? commit(draftRef.current) : false), [commit]);
  const commitNow = useCallback(
    (next: T) => {
      draftRef.current = next;
      setDraftState(next);
      return commit(next);
    },
    [commit],
  );

  return { draft, setDraft, flush, commitNow };
}
