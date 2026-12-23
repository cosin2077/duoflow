import { DEFAULT_STARTER_TEMPLATES } from "@duoflow/contracts";
import type { StaticMessageKey, TranslateFn } from "@duoflow/i18n";
import {
  BookOpen,
  CircleDot,
  Compass,
  FileText,
  Languages,
  LayoutGrid,
  type LucideProps,
  Search,
  Table2,
  Wand2,
} from "lucide-react";
import type { ComponentType } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

function FormTemplateIcon(props: LucideProps) {
  const { t } = useI18n();
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
      width={props.size ?? 16}
      height={props.size ?? 16}
    >
      <title>{t("starter.iconForm")}</title>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 9h6M7 13h10M7 17h4" />
    </svg>
  );
}
type TemplateIcon = ComponentType<LucideProps>;

/**
 * R11 空状态建议卡的视觉映射：仅对内置默认模板（label+prompt 双匹配，防止用户
 * 自定义同名不同 prompt 的模板误用内置描述）给出图标、本地化文案与一句说明；
 * 其它模板不臆造描述，回退为提示词本身，图标按 label 近似选择。
 */
const EXPLAIN_STARTER = DEFAULT_STARTER_TEMPLATES.find((item) => item.label === "认知脚手架精学");
const LEGACY_EXPLAIN_STARTER_PROMPT =
  "帮我真正学懂当前页面的内容。请你作为我的“认知脚手架”，按以下层次引导我：\n1. 全局直觉：先用 1～2 句大白话说清它在解决什么问题、最核心的思路是什么；\n2. 由浅入深：按从易到难的顺序逐步拆解关键概念和推理链，遇到专业术语请用通俗类比或具体例子说明；\n3. 系统框架：将核心要点串成清晰的知识结构（指出各部分关系、适用边界或易混淆点）；\n4. 巩固检验：最后给出 2～3 个简短思考题或下一步追问方向，帮我确认是否真正掌握。";

const EXPLAIN_STARTER_VISUAL = {
  icon: BookOpen,
  labelKey: "starter.builtin.explain.label" as StaticMessageKey,
  descKey: "starter.builtin.explain.desc" as StaticMessageKey,
  promptKey: "starter.builtin.explain.prompt" as StaticMessageKey,
  desc: "分步拆解互动引导，确认掌握再推进",
};

const DEFAULT_STARTER_TEMPLATES_VISUALS: Readonly<
  Record<
    string,
    {
      icon: TemplateIcon;
      labelKey: StaticMessageKey;
      descKey: StaticMessageKey;
      promptKey: StaticMessageKey;
      desc: string;
    }
  >
> = {
  ...(EXPLAIN_STARTER
    ? {
        [`${EXPLAIN_STARTER.label}|${EXPLAIN_STARTER.prompt}`]: EXPLAIN_STARTER_VISUAL,
        [`${EXPLAIN_STARTER.label}|${LEGACY_EXPLAIN_STARTER_PROMPT}`]: EXPLAIN_STARTER_VISUAL,
      }
    : {}),
  "精炼总结当前页面|帮我总结当前页面的内容，用精炼、有条理的语言提炼核心观点和关键结论。": {
    icon: FileText,
    labelKey: "starter.builtin.conciseSummary.label",
    descKey: "starter.builtin.conciseSummary.desc",
    promptKey: "starter.builtin.conciseSummary.prompt",
    desc: "提炼核心观点与关键结论，省时速览",
  },
  "深度调研当前主题|/research 结合当前页面主题进行深度调研，梳理背景、核心亮点、局限性与同类对比，并标注可靠来源。":
    {
      icon: Compass,
      labelKey: "starter.builtin.topicResearch.label",
      descKey: "starter.builtin.topicResearch.desc",
      promptKey: "starter.builtin.topicResearch.prompt",
      desc: "多源查证背景与优缺点，结论可溯源",
    },
  "提取关键信息与要点|帮我提取当前页面里的关键信息、数据或表格，整理成结构清晰、方便直接复用的清单或表格。":
    {
      icon: Table2,
      labelKey: "starter.builtin.extractKeyInfo.label",
      descKey: "starter.builtin.extractKeyInfo.desc",
      promptKey: "starter.builtin.extractKeyInfo.prompt",
      desc: "整理表格、清单或重点数据，方便复用",
    },
};

/** 非默认模板的图标按 label 关键词近似，不匹配则按序回退基础集合。 */
const LABEL_ICON_HINTS: ReadonlyArray<{ match: RegExp; icon: TemplateIcon }> = [
  { match: /教|录|技能|teach|record/iu, icon: CircleDot },
  { match: /改造|样式|排版|外挂|restyle|overlay/iu, icon: Wand2 },
  { match: /看板|对比|跨页|compare|board/iu, icon: LayoutGrid },
  { match: /调研|溯源|research/iu, icon: Compass },
  { match: /翻译|译|translate/iu, icon: Languages },
  { match: /填|表单|form/iu, icon: FormTemplateIcon },
  { match: /提取|数据|翻页|导出|csv|extract/iu, icon: Table2 },
  { match: /搜索|search/iu, icon: Search },
  { match: /总结|摘要|页|summary|page/iu, icon: FileText },
];
const FALLBACK_TEMPLATE_ICONS: readonly TemplateIcon[] = [
  BookOpen,
  FileText,
  Search,
  FormTemplateIcon,
];

export interface EditableStarterTemplate {
  label: string;
  prompt: string;
  canonical?: { label: string; prompt: string };
  initialLocalized?: { label: string; prompt: string };
}

export function toEditableStarterTemplate(
  item: { label: string; prompt: string },
  index: number,
  t: TranslateFn,
): EditableStarterTemplate {
  const known = DEFAULT_STARTER_TEMPLATES_VISUALS[`${item.label}|${item.prompt}`];
  if (!known) {
    return { label: item.label, prompt: item.prompt };
  }
  const displayLabel = t(known.labelKey);
  const displayPrompt = t(known.promptKey);
  return {
    label: displayLabel,
    prompt: displayPrompt,
    canonical: { label: item.label, prompt: item.prompt },
    initialLocalized: { label: displayLabel, prompt: displayPrompt },
  };
}

export function fromEditableStarterTemplate(item: EditableStarterTemplate): {
  label: string;
  prompt: string;
} {
  if (
    item.canonical &&
    item.initialLocalized &&
    item.label === item.initialLocalized.label &&
    item.prompt === item.initialLocalized.prompt
  ) {
    return { ...item.canonical };
  }
  return { label: item.label, prompt: item.prompt };
}

export function starterTemplateVisual(
  label: string,
  prompt: string,
  index: number,
  t?: TranslateFn,
): {
  icon: TemplateIcon;
  displayLabel: string;
  displayPrompt: string;
  desc?: string;
  badge?: string;
  accessibleName: string;
} {
  const known = DEFAULT_STARTER_TEMPLATES_VISUALS[`${label}|${prompt}`];
  if (known) {
    const displayLabel = t ? t(known.labelKey) : label;
    const displayPrompt = t ? t(known.promptKey) : prompt;
    const desc = t ? t(known.descKey) : known.desc;
    return {
      icon: known.icon,
      displayLabel,
      displayPrompt,
      desc,
      accessibleName: displayLabel,
    };
  }
  return {
    icon:
      LABEL_ICON_HINTS.find(({ match }) => match.test(label))?.icon ??
      FALLBACK_TEMPLATE_ICONS[index % FALLBACK_TEMPLATE_ICONS.length] ??
      FileText,
    displayLabel: label,
    displayPrompt: prompt,
    accessibleName: label,
  };
}
