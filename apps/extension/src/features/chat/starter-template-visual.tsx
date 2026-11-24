import type { LocaleCode, StaticMessageKey, TranslateFn } from "@duoflow/i18n";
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
const DEFAULT_STARTER_TEMPLATES_VISUALS: Readonly<
  Record<
    string,
    {
      icon: TemplateIcon;
      labelKey: StaticMessageKey;
      descKey: StaticMessageKey;
      promptKey: StaticMessageKey;
      badgeKey?: StaticMessageKey;
      desc: string;
      badge?: string;
      /** 视觉改版前既有可访问名称，中文下保留以兼容既有测试。 */
      legacyName?: string;
    }
  >
> = {
  "通俗讲解这篇内容|帮我用通俗易懂的语言讲明白当前页面的核心内容，遇到专业或复杂概念请举例说明。":
    {
      icon: BookOpen,
      labelKey: "starter.builtin.explain.label",
      descKey: "starter.builtin.explain.desc",
      promptKey: "starter.builtin.explain.prompt",
      desc: "拆解复杂概念，用大白话讲明白",
    },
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
  // Previous built-in showcase templates preserved for users who saved older defaults.
  "教我做一遍|/record": {
    icon: CircleDot,
    labelKey: "starter.builtin.teach.label",
    descKey: "starter.builtin.teach.desc",
    promptKey: "starter.builtin.teach.prompt",
    badgeKey: "starter.builtin.teach.badge",
    desc: "演示一次重复流程，自动沉淀为专属技能",
    badge: "需页面权限",
  },
  "改造当前页面|帮我改造当前页面：隐藏侧边干扰元素、优化正文阅读排版，并按需添加一个实用小按钮。": {
    icon: Wand2,
    labelKey: "starter.builtin.restyle.label",
    descKey: "starter.builtin.restyle.desc",
    promptKey: "starter.builtin.restyle.prompt",
    badgeKey: "starter.builtin.restyle.badge",
    desc: "隐藏干扰元素、优化排版或加小按钮",
    badge: "需页面源码",
  },
  "跨页生成对比看板|读取我关联的标签页，统一提取核心信息、优缺点和原链接，生成一个可筛选、可排序的交互式对比看板给我预览。":
    {
      icon: LayoutGrid,
      labelKey: "starter.builtin.compareBoard.label",
      descKey: "starter.builtin.compareBoard.desc",
      promptKey: "starter.builtin.compareBoard.prompt",
      badgeKey: "starter.builtin.compareBoard.badge",
      desc: "多个关联标签页聚合成交互式对比看板",
      badge: "开箱即用",
    },
  "自动翻页导出 CSV|帮我自动翻阅当前列表的前 5 页，提取每条记录的关键字段并自动去重，导出成可直接用 Excel 打开的 CSV 文件供我下载。":
    {
      icon: Table2,
      labelKey: "starter.builtin.paginateCsv.label",
      descKey: "starter.builtin.paginateCsv.desc",
      promptKey: "starter.builtin.paginateCsv.prompt",
      badgeKey: "starter.builtin.paginateCsv.badge",
      desc: "自动翻页去重采集，生成 Excel 可用 CSV",
      badge: "需页面权限",
    },
  "深度可溯源调研|/research 针对当前页面主题进行多源深度调研，输出每条结论都能点回原始来源的结构化对比报告。":
    {
      icon: Compass,
      labelKey: "starter.builtin.deepResearch.label",
      descKey: "starter.builtin.deepResearch.desc",
      promptKey: "starter.builtin.deepResearch.prompt",
      badgeKey: "starter.builtin.deepResearch.badge",
      desc: "多源深挖核验，每条结论都能点回原文",
      badge: "需搜索 Key",
    },
  // Legacy built-in templates preserved for users who saved older defaults.
  "总结这个页面|总结当前页面": {
    icon: FileText,
    labelKey: "starter.builtin.summarize.label",
    descKey: "starter.builtin.summarize.desc",
    promptKey: "starter.builtin.summarize.prompt",
    desc: "提炼要点与结论",
    legacyName: "总结当前页",
  },
  "帮我填写表单|帮我填写表单": {
    icon: FormTemplateIcon,
    labelKey: "starter.builtin.fillForm.label",
    descKey: "starter.builtin.fillForm.desc",
    promptKey: "starter.builtin.fillForm.prompt",
    desc: "根据你提供的信息自动填写",
  },
  "翻译成中文|把页面内容翻译成中文": {
    icon: Languages,
    labelKey: "starter.builtin.translate.label",
    descKey: "starter.builtin.translate.desc",
    promptKey: "starter.builtin.translate.prompt",
    desc: "按你的语言设置，保留原有排版",
  },
  "提取页面数据|提取页面数据": {
    icon: Table2,
    labelKey: "starter.builtin.extract.label",
    descKey: "starter.builtin.extract.desc",
    promptKey: "starter.builtin.extract.prompt",
    desc: "表格、列表导出为 CSV",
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

export function starterTemplateVisual(
  label: string,
  prompt: string,
  index: number,
  t?: TranslateFn,
  locale?: LocaleCode,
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
    const badge = known.badgeKey ? (t ? t(known.badgeKey) : known.badge) : undefined;
    const accessibleName =
      known.legacyName && (!locale || locale === "zh-CN") ? known.legacyName : displayLabel;
    return {
      icon: known.icon,
      displayLabel,
      displayPrompt,
      desc,
      ...(badge !== undefined ? { badge } : {}),
      accessibleName,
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
