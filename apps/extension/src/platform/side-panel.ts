export interface SidePanelBehaviorApi {
  setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void>;
}

export interface SidePanelOpenApi {
  open(options: { tabId: number }): Promise<void>;
}

export interface OptionsPageApi {
  openOptionsPage(): Promise<void>;
}

export async function configureSidePanel(
  api: SidePanelBehaviorApi = chrome.sidePanel,
): Promise<void> {
  await api.setPanelBehavior({ openPanelOnActionClick: true });
}

export async function openExtensionSurface(
  sidePanel: SidePanelOpenApi,
  runtime: OptionsPageApi,
  tabId: number | undefined,
): Promise<void> {
  if (tabId === undefined) {
    await runtime.openOptionsPage();
    return;
  }
  try {
    await sidePanel.open({ tabId });
  } catch {
    await runtime.openOptionsPage();
  }
}
