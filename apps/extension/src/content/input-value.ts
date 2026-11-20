/** Normalize model text for constrained HTML inputs. Pure: no DOM. */
export function formatConstrainedInput(
  type: string,
  value: string,
  constraints: { min?: string; max?: string; step?: string } = {},
): string {
  const text = value.trim();
  switch (type) {
    case "time":
      return formatTime(text);
    case "date":
      return formatDate(text);
    case "datetime-local":
      return formatDateTimeLocal(text);
    case "month":
      return formatMonth(text);
    case "week":
      return formatWeek(text);
    case "number":
    case "range":
      return formatNumber(text, constraints.step);
    case "color":
      return formatColor(text);
    default:
      return value;
  }
}

export function constrainedInputHint(
  type: string,
  constraints: { min?: string; max?: string; step?: string } = {},
): string {
  const bounds = [
    constraints.min ? `min ${constraints.min}` : "",
    constraints.max ? `max ${constraints.max}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const step = constraints.step ? `step ${constraints.step}` : "";
  const shape = (() => {
    switch (type) {
      case "time":
        return "HH:mm or HH:mm:ss";
      case "date":
        return "YYYY-MM-DD";
      case "datetime-local":
        return "YYYY-MM-DDTHH:mm";
      case "month":
        return "YYYY-MM";
      case "week":
        return "YYYY-Www";
      case "number":
      case "range":
        return "a number";
      case "color":
        return "#rrggbb";
      default:
        return "the field format";
    }
  })();
  return [shape, bounds, step].filter(Boolean).join("; ");
}

function formatTime(value: string): string {
  const clock = value.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/u);
  if (clock) return joinTime(clock[1] ?? "", clock[2] ?? "", clock[3]);
  const meridiem = value.match(/^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([ap])\.?m\.?$/iu);
  if (!meridiem) return value.trim();
  let hour = Number(meridiem[1]);
  const period = (meridiem[4] ?? "").toLowerCase();
  if (period === "p" && hour < 12) hour += 12;
  if (period === "a" && hour === 12) hour = 0;
  return joinTime(String(hour), meridiem[2] ?? "00", meridiem[3]);
}

function joinTime(hourText: string, minute: string, second: string | undefined): string {
  const hour = Number(hourText);
  if (hour > 23 || Number(minute) > 59 || (second !== undefined && Number(second) > 59)) {
    return `${hourText.padStart(2, "0")}:${minute}${second ? `:${second}` : ""}`;
  }
  const base = `${String(hour).padStart(2, "0")}:${minute}`;
  return second ? `${base}:${second}` : base;
}

function formatDate(value: string): string {
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const slash = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/u);
  if (!slash) return value;
  return `${slash[3]}-${(slash[1] ?? "").padStart(2, "0")}-${(slash[2] ?? "").padStart(2, "0")}`;
}

function formatDateTimeLocal(value: string): string {
  const compact = value.trim().replace(" ", "T");
  const match = compact.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/u);
  if (match) return `${match[1]}T${match[2]}`;
  return compact;
}

function formatMonth(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})(?:-\d{2})?$/u);
  return match ? `${match[1]}-${match[2]}` : value;
}

function formatWeek(value: string): string {
  const named = value.match(/^(\d{4})-W(\d{1,2})$/iu);
  if (named) return `${named[1]}-W${(named[2] ?? "").padStart(2, "0")}`;
  return value;
}

function formatNumber(value: string, step: string | undefined): string {
  const numeric = Number(value.replace(/,/g, ""));
  if (!Number.isFinite(numeric)) return value;
  if (step === undefined || step === "any") return String(numeric);
  const decimals = step.split(".")[1]?.length ?? 0;
  return decimals > 0 ? numeric.toFixed(decimals) : String(numeric);
}

function formatColor(value: string): string {
  const hex = value.trim();
  if (/^#[0-9a-f]{6}$/iu.test(hex)) return hex.toLowerCase();
  const short = hex.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/iu);
  if (short)
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  return hex;
}
