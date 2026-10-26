// 未配置模型时的提前引导：三处表面（侧栏、页面面板、Mini HUD）共用同一组文案，
// 与 providerConfigured 的语义绑定——只有显式 false 才是未配置，undefined 是加载中。
export const PROVIDER_ONBOARDING_TITLE = "连接模型，开始第一个任务";
// 扩展界面目前固定中文；不根据宿主网页或浏览器语言切换局部提示。
// 英文界面接入时由调用者显式传入界面语言。
export function providerOnboardingHint(language: "zh-CN" | "en" = "zh-CN"): string {
  return language === "en"
    ? "Basic chat and page actions need no extra services. Chrome may warn “Read and change all your data on all websites” for page reading and actions; “Read your browsing history” lets Web Assist identify tab URLs and titles to follow the current page; “Display notifications” reports task results. Debugging permission supports enhanced page control. Continue only if you trust this extension."
    : "基础对话与网页操作无需配置其他服务。Chrome 可能提示“读取和更改您在所有网站上的数据”，用于读取网页和执行页面操作；“读取您的浏览记录”用于识别标签页地址与标题、跟随当前网页；“显示通知”用于提示任务结果。调试权限用于增强页面控制。请仅在信任本扩展时继续。";
}
export const PROVIDER_ONBOARDING_HINT = providerOnboardingHint("zh-CN");
export const PROVIDER_ONBOARDING_ACTION = "连接模型";
export const PROVIDER_NOT_CONFIGURED_ERROR = "请先连接模型，再发送指令。草稿已为你保留。";
