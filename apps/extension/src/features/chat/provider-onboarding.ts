// 未配置模型时的提前引导：三处表面（侧栏、页面面板、Mini HUD）共用同一组文案，
// 与 providerConfigured 的语义绑定——只有显式 false 才是未配置，undefined 是加载中。
export function providerOnboardingTitle(language: "zh-CN" | "en" = "zh-CN"): string {
  return language === "en" ? "Connect a model" : "连接一个模型";
}
export function providerOnboardingAction(language: "zh-CN" | "en" = "zh-CN"): string {
  return language === "en" ? "Connect model" : "连接模型";
}
export const PROVIDER_ONBOARDING_TITLE = providerOnboardingTitle("zh-CN");
// 扩展界面目前固定中文；不根据宿主网页或浏览器语言切换局部提示。
// 英文界面接入时由调用者显式传入界面语言。
export function providerOnboardingHint(language: "zh-CN" | "en" = "zh-CN"): string {
  return language === "en"
    ? "Your API key stays locally in Chrome. Connect a model to summarize pages, fill forms, and automate tasks."
    : "密钥仅保存在本机浏览器，连接模型后即可读页面、填表单、跨页协助。";
}
export function providerOnboardingPermissions(language: "zh-CN" | "en" = "zh-CN"): string {
  return language === "en"
    ? "Chrome may ask to read and change site data (page actions), read browsing history (follow the current tab), show notifications (task results), and use the debugger (enhanced page control)."
    : "Chrome 可能会请求：读取和更改网站数据（页面操作）、浏览记录（跟随当前标签页）、通知（任务结果）、调试权限（增强页面控制）。";
}
export const PROVIDER_ONBOARDING_HINT = providerOnboardingHint("zh-CN");
export const PROVIDER_ONBOARDING_ACTION = providerOnboardingAction("zh-CN");
export const PROVIDER_NOT_CONFIGURED_ERROR = "请先连接模型，再发送指令。草稿已为你保留。";
