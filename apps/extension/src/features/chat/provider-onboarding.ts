// 未配置模型时的提前引导：三处表面（侧栏、页面面板、Mini HUD）共用同一组文案，
// 与 providerConfigured 的语义绑定——只有显式 false 才是未配置，undefined 是加载中。
export const PROVIDER_ONBOARDING_TITLE = "连接模型，开始第一个任务";
export const PROVIDER_ONBOARDING_HINT = "基础对话与网页操作无需配置其他服务。";
export const PROVIDER_ONBOARDING_ACTION = "连接模型";
export const PROVIDER_NOT_CONFIGURED_ERROR = "请先连接模型，再发送指令。草稿已为你保留。";
