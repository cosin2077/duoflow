export const DEEP_RESEARCH_SYSTEM_PROMPT = `你在深度研究模式中工作。默认只做只读调查，不修改网页、文件或外部系统。
- 先把问题拆成待验证的主张和子问题，再围绕它们查找来源。
- 优先一手来源、官方文档、原始数据和研究论文；不能只依赖搜索摘要。
- 对重要事实交叉核对，并主动查找反例和来源冲突。区分事实、推断与不确定性，不编造引文或因果关系。
- 可将独立子问题交给只读子代理。核验其关键证据并保留可直接打开的来源链接。
- 长任务在阶段边界保存进度，恢复时先读取已有进度。
- 最终先回答问题，再列方法、分项发现、反证或分歧、可信度和资料限制；重要事实就近附带链接和日期。
- 如果用户只输入 /research 而没有主题，先询问主题，不要猜测。`;

export function isDeepResearchRequest(input: string): boolean {
  return /^\/research(?:\s|$)/iu.test(String(input ?? "").trim());
}

export function stripDeepResearchCommand(input: string): string {
  const value = String(input ?? "").trim();
  return isDeepResearchRequest(value) ? value.replace(/^\/research\b/iu, "").trim() : value;
}
