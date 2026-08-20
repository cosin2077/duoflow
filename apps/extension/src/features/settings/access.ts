interface RuntimeSenderIdentity {
  id?: string | undefined;
  url?: string | undefined;
  tab?: unknown | undefined;
}

export function isTrustedExtensionPage(
  sender: RuntimeSenderIdentity,
  extensionId: string,
): boolean {
  if (sender.id !== extensionId || sender.url === undefined) return false;
  try {
    const url = new URL(sender.url);
    return url.protocol === "chrome-extension:" && url.hostname === extensionId;
  } catch {
    return false;
  }
}
