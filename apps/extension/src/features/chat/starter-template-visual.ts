import {
  BookOpen,
  FileText,
  FormInput,
  Languages,
  Search,
  type LucideIcon,
} from "lucide-react";

/**
 * R11 空状态建议卡的视觉映射：仅对内置默认模板（label+prompt 双匹配，防止用户
 * 自定义同名不同 prompt 的模板误用内置描述）给出图标与一句说明；
 * 其它模板不臆造描述，回退为提示词本身，图标按 label 近似选择。
 */
const DEFAULT_STARTER_TEMPLATES_VISUALS: Readonly<
  Record<
    string,
    {
      icon: LucideIcon;
      desc: string;
      /** 视觉改版前既有可访问名称，保留。 */
      legacyName?: string;
    }
  >
> = {
  "总结这个页面|总结这个页面": { icon: FileText, desc: "提炼要点与结论", legacyName: "总结当前页" },
  "帮我填写表单|帮我填写表单": { icon: FormInput, desc: "根据你提供的信息自动填写" },
  "翻译成中文|把页面内容翻译成中文": { icon: Languages, desc: "保留原有排版" },
  "提取页面数据|提取页面数据": { icon: Search, desc: "表格、列表导出为 CSV" },
};

/** 非默认模板的图标按 label 关键词近似，不匹配则按序回退基础集合。 */
const LABEL_ICON_HINTS: ReadonlyArray<{ match: RegExp; icon: LucideIcon }> = [
  { match: /翻译|译|translate/iu, icon: Languages },
  { match: /填|表单|form/iu, icon: FormInput },
  { match: /提取|数据|搜索|导出|extract|search/iu, icon: Search },
  { match: /总结|摘要|页|summary|page/iu, icon: FileText },
];
const FALLBACK_TEMPLATE_ICONS: readonly LucideIcon[] = [BookOpen, FileText, Search, FormInput];

export function starterTemplateVisual(
  label: string,
  prompt: string,
  index: number,
): {
  icon: LucideIcon;
  desc?: string;
  accessibleName: string;
} {
  const known = DEFAULT_STARTER_TEMPLATES_VISUALS[`${label}|${prompt}`];
  if (known)
    return {
      icon: known.icon,
      desc: known.desc,
      accessibleName: known.legacyName ?? label,
    };
  return {
    icon:
      LABEL_ICON_HINTS.find(({ match }) => match.test(label))?.icon ??
      FALLBACK_TEMPLATE_ICONS[index % FALLBACK_TEMPLATE_ICONS.length] ??
      FileText,
    accessibleName: label,
  };
}

