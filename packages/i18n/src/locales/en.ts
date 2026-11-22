import type { MessageCatalog } from "./zh-CN";

export const en = {
  // Common actions
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.confirm": "Confirm",
  "common.delete": "Delete",
  "common.edit": "Edit",
  "common.retry": "Retry",
  "common.copy": "Copy",
  "common.settings": "Settings",
  "common.tasks": "Tasks",
  "common.back": "Back",

  // Language settings
  "settings.language.label": "Interface language",
  "settings.language.description": "Choose the extension UI language (follow browser or override)",
  "settings.language.system": "Follow browser",

  // Chat & Composer
  "chat.newConversation": "New chat",
  "chat.history": "History",
  "chat.searchHistory": "Search chats...",
  "chat.pureChat": "Chat only",
  "chat.localFile": "Local file",
  "chat.untitledPage": "Untitled page",
  "chat.stopTask": "Stop task",
  "chat.send": "Send",
  "chat.waitingApproval": "Approval needed",
  "chat.running": "Running",
  "chat.completed": "Completed",
  "chat.stopped": "Stopped",

  // History date labels
  "history.today": "Today · {date}",
  "history.yesterday": "Yesterday · {date}",
  "history.weekday": "{weekday} · {date}",

  // Approval card
  "approval.title": "Agent permission request",
  "approval.pending": "Pending",
  "approval.approve": "Allow",
  "approval.approveAndContinue": "Approve & continue",
  "approval.reject": "Deny",
  "approval.technicalInfo": "Technical details",
  "approval.scope.page": "Current page",
  "approval.scope.browser": "Browser",
  "approval.scope.network": "Network",
  "approval.scope.local": "Local data",
  "approval.risk.low": "Low risk",
  "approval.risk.medium": "Medium risk",
  "approval.risk.high": "High risk",
  "approval.risk.critical": "Critical risk",
  "approval.effect.read": "Reads required information without modifying target content.",
  "approval.effect.reversibleWrite": "Performs a reversible modification.",
  "approval.effect.externalWrite":
    "May affect the page, files, or external services; review target and details before approving.",

  // Notifications
  "notifications.completed": "{product} task completed",
  "notifications.failed": "{product} task failed",
  "notifications.uncertain": "{product} task needs review",
  "notifications.recovered": "{product} task resumed",

  // Structured errors
  "errors.staleRunConflict":
    "This chat already has an active or pending task. The latest state has been synced; please resolve or stop it first.",
  "errors.noPendingApproval": "This permission request has expired or was already handled.",
  "errors.noActiveProvider": "No model configured yet. Please set up an API provider in Settings.",
  "errors.targetUnavailable":
    "The target tab is closed or unavailable. Your input is preserved; please select a new target.",
} as const satisfies MessageCatalog;
