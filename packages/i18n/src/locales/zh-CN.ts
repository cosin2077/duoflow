export const zhCN = {
  // Common actions
  "common.save": "保存",
  "common.cancel": "取消",
  "common.close": "关闭",
  "common.confirm": "确认",
  "common.delete": "删除",
  "common.edit": "编辑",
  "common.retry": "重试",
  "common.copy": "复制",
  "common.settings": "设置",
  "common.tasks": "任务",
  "common.back": "返回",

  // Language settings
  "settings.language.label": "界面语言",
  "settings.language.description": "切换扩展界面显示语言（跟随浏览器或手动指定）",
  "settings.language.system": "跟随浏览器",

  // Chat & Composer
  "chat.newConversation": "新建会话",
  "chat.history": "历史会话",
  "chat.searchHistory": "搜索会话...",
  "chat.pureChat": "纯对话",
  "chat.localFile": "本地文件",
  "chat.untitledPage": "未命名页面",
  "chat.stopTask": "停止任务",
  "chat.send": "发送",
  "chat.waitingApproval": "等待授权",
  "chat.running": "运行中",
  "chat.completed": "已完成",
  "chat.stopped": "已停止",

  // History date labels
  "history.today": "今天 · {date}",
  "history.yesterday": "昨天 · {date}",
  "history.weekday": "{weekday} · {date}",

  // Approval card
  "approval.title": "Agent 请求权限",
  "approval.pending": "待确认",
  "approval.approve": "允许",
  "approval.reject": "拒绝",

  // Notifications
  "notifications.completed": "{product} 任务已完成",
  "notifications.failed": "{product} 任务失败",
  "notifications.uncertain": "{product} 任务需要确认",
  "notifications.recovered": "{product} 任务已恢复",

  // Structured errors
  "errors.staleRunConflict":
    "当前会话已有进行中或待确认的任务，已为你同步最新状态，请先处理或停止后再继续。",
  "errors.noPendingApproval": "该权限请求已失效或已处理",
  "errors.noActiveProvider": "尚未配置模型，请先在设置中填写 API。",
  "errors.targetUnavailable": "执行目标已关闭或不可用。输入已保留，请选择新的执行目标。",
} as const;

export type MessageKey = keyof typeof zhCN;
export type MessageCatalog = Record<MessageKey, string>;
