import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("Chrome _locales zh_CN and en message catalogs are valid JSON with matching keys", () => {
  const localesRoot = path.resolve(process.cwd(), "apps/extension/public/_locales");
  const zhPath = path.join(localesRoot, "zh_CN/messages.json");
  const enPath = path.join(localesRoot, "en/messages.json");

  const zh = JSON.parse(fs.readFileSync(zhPath, "utf8"));
  const en = JSON.parse(fs.readFileSync(enPath, "utf8"));

  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  assert.deepEqual(enKeys, zhKeys, "_locales/en/messages.json keys must match zh_CN");

  for (const key of zhKeys) {
    assert.equal(typeof zh[key]?.message, "string", `zh_CN.${key}.message must be a string`);
    assert.ok(zh[key].message.trim().length > 0, `zh_CN.${key}.message must be non-empty`);
    assert.equal(typeof en[key]?.message, "string", `en.${key}.message must be a string`);
    assert.ok(en[key].message.trim().length > 0, `en.${key}.message must be non-empty`);
  }
});

test("wxt.config.ts declares default_locale matching an existing _locales directory", () => {
  const configPath = path.resolve(process.cwd(), "apps/extension/wxt.config.ts");
  const source = fs.readFileSync(configPath, "utf8");
  const match = source.match(/default_locale:\s*["']([^"']+)["']/u);
  assert.ok(match?.[1], "manifest must declare default_locale whenever public/_locales exists");
  const defaultCatalog = path.resolve(
    process.cwd(),
    `apps/extension/public/_locales/${match[1]}/messages.json`,
  );
  assert.ok(
    fs.existsSync(defaultCatalog),
    `default_locale "${match[1]}" must have a catalog at ${defaultCatalog}`,
  );
});

const I18N_MIGRATED_UI_FILES = [
  "apps/extension/entrypoints/attachment-preview/main.tsx",
  "apps/extension/entrypoints/welcome/App.tsx",
  "apps/extension/entrypoints/welcome/ModelSetupCard.tsx",
  "apps/extension/src/app/ExtensionShell.tsx",
  "apps/extension/src/features/audio/SpeechPlaybackButtons.tsx",
  "apps/extension/src/features/capture/RegionCapture.tsx",
  "apps/extension/src/features/chat/ActivityBar.tsx",
  "apps/extension/src/features/chat/ApprovalPrompt.tsx",
  "apps/extension/src/features/chat/AttachmentDropZone.tsx",
  "apps/extension/src/features/chat/CompactionFeedback.tsx",
  "apps/extension/src/features/chat/ConversationPermission.tsx",
  "apps/extension/src/features/chat/InlineNotice.tsx",
  "apps/extension/src/features/chat/MessageQueue.tsx",
  "apps/extension/src/features/chat/RequestPreview.tsx",
  "apps/extension/src/features/chat/SafeMarkdown.tsx",
  "apps/extension/src/features/chat/StopConfirmBar.tsx",
  "apps/extension/src/features/chat/use-slash-command-autocomplete.tsx",
  "apps/extension/src/features/research/AnnotationManager.tsx",
  "apps/extension/src/features/research/ClipLibrary.tsx",
  "apps/extension/src/features/runs/PersistentTaskList.tsx",
  "apps/extension/src/features/settings/AboutView.tsx",
  "apps/extension/src/features/settings/BrowserControlView.tsx",
  "apps/extension/src/features/settings/ChatPreferenceFields.tsx",
  "apps/extension/src/features/settings/CompanionView.tsx",
  "apps/extension/src/features/settings/ConfigurationStatus.tsx",
  "apps/extension/src/features/settings/ConversationExportView.tsx",
  "apps/extension/src/features/settings/PageDismissConfirmation.tsx",
  "apps/extension/src/features/settings/PageExtensionsView.tsx",
  "apps/extension/src/features/settings/PageSourceControlView.tsx",
  "apps/extension/src/features/settings/PermissionsView.tsx",
  "apps/extension/src/features/settings/ReferenceCommandsView.tsx",
  "apps/extension/src/features/settings/ReflectionSettings.tsx",
  "apps/extension/src/features/settings/SecretInput.tsx",
  "apps/extension/src/features/settings/SecretTextarea.tsx",
  "apps/extension/src/features/settings/SettingsCloseConfirmation.tsx",
  "apps/extension/src/features/settings/SettingsHeader.tsx",
  "apps/extension/src/features/settings/SettingsOverview.tsx",
  "apps/extension/src/features/settings/ShortcutsView.tsx",
  "apps/extension/src/features/settings/SidePanelSettingsLayout.tsx",
  "apps/extension/src/features/settings/SiteOverrideButton.tsx",
  "apps/extension/src/features/settings/StarterTemplatesSettings.tsx",
  "apps/extension/src/features/sidepanel/SidePanelClipsView.tsx",
  "apps/extension/src/features/sidepanel/WideTabReadOnlyView.tsx",
  "apps/extension/src/platform/ui/NumberInput.tsx",
  "apps/extension/src/platform/ui/Select.tsx",
];

test("migrated UI components contain no unlocalized non-comment Chinese literals", () => {
  const offenders = [];
  for (const rel of I18N_MIGRATED_UI_FILES) {
    const abs = path.resolve(process.cwd(), rel);
    const src = fs.readFileSync(abs, "utf8");
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
    const hits = stripped.match(/[\u4e00-\u9fff][^\n"'`<>}]*/g);
    if (hits && hits.length > 0) {
      offenders.push(`${rel}: ${hits.slice(0, 3).join(" | ")}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Unlocalized Chinese strings found in migrated UI files:\n${offenders.join("\n")}`,
  );
});
