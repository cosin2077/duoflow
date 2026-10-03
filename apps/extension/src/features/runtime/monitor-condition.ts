import type { MonitorCondition, MonitorObservation } from "@web-assist/contracts";

interface Decimal {
  coefficient: bigint;
  scale: number;
}
export function parseMonitorNumber(value: string | number): Decimal | undefined {
  const text = String(value)
    .trim()
    .replace(/^[¥￥$€£]\s*/u, "")
    .replace(/\s*%$/u, "");
  if (!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+)|\d+)(?:\.\d+)?$/u.test(text) || text.length > 256)
    return undefined;
  const normalized = text.replaceAll(",", "");
  const [integer = "0", fraction = ""] = normalized.split(".");
  return { coefficient: BigInt(`${integer}${fraction}`), scale: fraction.length };
}
function subtract(left: Decimal, right: Decimal): Decimal {
  const scale = Math.max(left.scale, right.scale);
  return {
    coefficient:
      left.coefficient * 10n ** BigInt(scale - left.scale) -
      right.coefficient * 10n ** BigInt(scale - right.scale),
    scale,
  };
}
function compare(left: Decimal, right: Decimal): number {
  const delta = subtract(left, right).coefficient;
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
}
export function evaluateMonitorCondition(
  condition: MonitorCondition,
  observation: MonitorObservation,
  baseline?: MonitorObservation,
): boolean | undefined {
  if (
    !observation.valid &&
    !(
      condition.kind === "element" &&
      ["present", "gone"].includes(condition.op) &&
      observation.error === "目标选择器匹配多个元素"
    )
  )
    return undefined;
  if (condition.kind === "element") {
    if (condition.op === "present") return observation.exists;
    if (condition.op === "gone") return !observation.exists;
    if (!observation.exists) return undefined;
    return condition.op === "visible"
      ? observation.visible
      : condition.op === "hidden"
        ? !observation.visible
        : observation.clickable;
  }
  if (!observation.exists || observation.text === undefined) return undefined;
  if (condition.kind === "text")
    return condition.op === "changed"
      ? baseline?.text === undefined
        ? undefined
        : observation.text !== baseline.text
      : condition.op === "includes"
        ? observation.text.includes(condition.value ?? "")
        : observation.text === condition.value;
  const current = parseMonitorNumber(observation.text);
  const threshold = parseMonitorNumber(condition.value);
  if (!current || !threshold) return undefined;
  let left = current;
  let right = threshold;
  if (condition.kind !== "number") {
    const original = baseline?.text === undefined ? undefined : parseMonitorNumber(baseline.text);
    if (!original || (condition.kind === "percent" && original.coefficient === 0n))
      return undefined;
    left = subtract(current, original);
    if (condition.kind === "percent") {
      left = { coefficient: left.coefficient * 100n, scale: left.scale };
      right = {
        coefficient:
          threshold.coefficient *
          (original.coefficient < 0n ? -original.coefficient : original.coefficient),
        scale: threshold.scale + original.scale,
      };
    }
  }
  const order = compare(left, right);
  return condition.op === "gt"
    ? order > 0
    : condition.op === "gte"
      ? order >= 0
      : condition.op === "lt"
        ? order < 0
        : condition.op === "lte"
          ? order <= 0
          : order === 0;
}
