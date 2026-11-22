import type { LocaleCode, StaticMessageKey, TranslateFn } from "@web-assist/i18n";
import { BookOpen, FileText, Languages, type LucideProps, Search, Table2 } from "lucide-react";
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
      desc: string;
      /** 视觉改版前既有可访问名称，中文下保留以兼容既有测试。 */
      legacyName?: string;
    }
  >
> = {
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
  { match: /翻译|译|translate/iu, icon: Languages },
  { match: /填|表单|form/iu, icon: FormTemplateIcon },
  { match: /提取|数据|搜索|导出|extract|search/iu, icon: Search },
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
  accessibleName: string;
} {
  const known = DEFAULT_STARTER_TEMPLATES_VISUALS[`${label}|${prompt}`];
  if (known) {
    const displayLabel = t ? t(known.labelKey) : label;
    const displayPrompt = t ? t(known.promptKey) : prompt;
    const desc = t ? t(known.descKey) : known.desc;
    const accessibleName =
      known.legacyName && (!locale || locale === "zh-CN") ? known.legacyName : displayLabel;
    return {
      icon: known.icon,
      displayLabel,
      displayPrompt,
      desc,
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
