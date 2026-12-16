import type {
  FastLanePlanner,
  FastLanePlanResult,
  SnapshotElementLite,
  VisionFrameSource,
} from "@duoflow/agent-core";

const BUTTON_LIKE_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "tab",
  "menuitem",
  "switch",
  "option",
]);

const MULTI_STEP_RE = /\b(and|then|after|before|into|until|while)\b|然后|并且|接着|再|并把/i;
const CLICK_INTENT_RE =
  /^(?:(?:please\s+)?(?:click|press|tap|toggle|check|uncheck|open|switch\s+to)\s+(?:on\s+|the\s+)?|请?(?:点击|按下|勾选|取消勾选|切换到|打开))(.+)$/i;
const SCROLL_INTENT_RE =
  /^(?:(?:please\s+)?scroll\s+(up|down)(?:\s+(\d+))?|向(上|下)滚动(?:\s*(\d+))?)$/i;

const EN_STOP = new Set([
  "the",
  "a",
  "an",
  "on",
  "in",
  "of",
  "to",
  "at",
  "for",
  "please",
  "button",
  "btn",
  "checkbox",
  "link",
  "tab",
  "option",
  "item",
  "icon",
  "element",
]);
const ZH_STOP_RE = /(?:请|点击|选择|打开|按下|切换到|勾选|的|按钮|复选框|链接|标签页|选项|个|条|项)/g;
const LATIN_RE = /[a-z0-9]+/g;
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g;

function normalizeLatin(text: string): string[] {
  const tokens = text.toLowerCase().match(LATIN_RE) ?? [];
  return tokens
    .filter((token) => !EN_STOP.has(token))
    .map((token) => (token.length > 3 && token.endsWith("s") && !token.endsWith("ss") ? token.slice(0, -1) : token));
}

function scoreSnapshotElement(query: string, el: SnapshotElementLite): number {
  if (el.enabled === false) return 0;
  const label = `${el.label ?? ""} ${el.placeholder ?? ""} ${el.value ?? ""}`.trim();
  if (!label) return 0;

  const qLatin = normalizeLatin(query);
  const qCjk = (query.replace(ZH_STOP_RE, " ").match(CJK_RE) ?? []).join("");
  if (qLatin.length === 0 && qCjk.length === 0) return 0;

  let parts = 0;
  let scoreAcc = 0;

  if (qLatin.length > 0) {
    const cTokens = new Set(normalizeLatin(label));
    let hits = 0;
    for (const token of qLatin) {
      if (cTokens.has(token)) {
        hits += 1;
      } else if ([...cTokens].some((cand) => cand.length > 2 && (cand.startsWith(token) || token.startsWith(cand)))) {
        hits += 0.85;
      }
    }
    scoreAcc += hits / qLatin.length;
    parts += 1;
  }

  if (qCjk.length > 0) {
    const cCjk = (label.match(CJK_RE) ?? []).join("");
    if (!cCjk) {
      scoreAcc += 0;
    } else if (label.trim() === qCjk || cCjk === qCjk) {
      scoreAcc += 1.0;
    } else if (cCjk.includes(qCjk)) {
      scoreAcc += 0.92;
    } else {
      let charHits = 0;
      for (const ch of qCjk) {
        if (cCjk.includes(ch)) charHits += 1;
      }
      scoreAcc += (charHits / qCjk.length) * 0.7;
    }
    parts += 1;
  }

  const base = parts > 0 ? scoreAcc / parts : 0;
  if (base < 0.75) return 0;
  const roleBoost = BUTTON_LIKE_ROLES.has(el.role.toLowerCase()) ? 0.08 : 0;
  return Math.min(1, base + roleBoost);
}

/**
 * OpenDive Lane-0 zero-LLM fast-lane planner.
 * Strictly emits a standard DuoFlow `ToolCall` (`click_element` or `scroll_page`)
 * so that ALL safety policies (`read_only`, `guarded` commit approval, `DocumentRegistry`,
 * trajectory logging) remain 100% enforced by DuoFlow's Dispatcher.
 */
export function createOpenDiveFastLanePlanner(deps: {
  frameSource: VisionFrameSource;
}): FastLanePlanner {
  return {
    id: "opendive-fast-lane",

    async tryPlan(input): Promise<FastLanePlanResult | null> {
      const cleaned = input.userText.trim().replace(/[.!?。！？]+$/u, "").trim();
      if (!cleaned || cleaned.includes("\n") || MULTI_STEP_RE.test(cleaned)) {
        return null;
      }

      const scrollMatch = SCROLL_INTENT_RE.exec(cleaned);
      if (scrollMatch) {
        const dirRaw = (scrollMatch[1] ?? scrollMatch[3] ?? "").toLowerCase();
        const direction = dirRaw === "down" || dirRaw === "下" ? "down" : "up";
        return {
          toolName: "scroll_page",
          arguments: { direction },
          reason: `instant-scroll-${direction}`,
          summary: `已通过快车道向${direction === "down" ? "下" : "上"}滚动页面。`,
        };
      }

      const clickMatch = CLICK_INTENT_RE.exec(cleaned);
      if (!clickMatch) return null;
      const targetQuery = clickMatch[1]?.trim() ?? "";
      if (!targetQuery || input.elements.length === 0) return null;

      let best: { el: SnapshotElementLite; score: number } | undefined;
      let secondScore = 0;
      for (const el of input.elements) {
        const score = scoreSnapshotElement(targetQuery, el);
        if (score <= 0) continue;
        if (!best || score > best.score) {
          secondScore = best?.score ?? 0;
          best = { el, score };
        } else if (score > secondScore) {
          secondScore = score;
        }
      }

      // Require high confidence AND clear margin over runner-up to avoid ambiguous clicks.
      if (!best || best.score < 0.8 || best.score - secondScore < 0.12) {
        return null;
      }

      const label = best.el.label || `#${best.el.idx}`;
      return {
        toolName: "click_element",
        arguments: { idx: best.el.idx },
        reason: `instant-click-idx-${best.el.idx}-score-${best.score.toFixed(2)}`,
        summary: `已通过零模型快车道点击「${label}」（#${best.el.idx}）。`,
      };
    },

    async waitForSettle(opts) {
      if (!deps.frameSource.waitForSettle) return false;
      return deps.frameSource.waitForSettle(opts);
    },
  };
}
