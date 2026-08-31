import { isOffscreenClipboardMessage } from "./messages";

interface TextClipboard {
  writeText(text: string): Promise<void>;
}

export async function handleOffscreenClipboardMessage(
  message: unknown,
  clipboard: TextClipboard,
): Promise<{ ok: true } | { ok: false; error: string } | undefined> {
  if (!isOffscreenClipboardMessage(message)) return undefined;
  try {
    await clipboard.writeText(message.text);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Clipboard write failed",
    };
  }
}
