// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChromeI18nProvider } from "../../platform/i18n/I18nContext";
import {
  buildExtensionMicSettingsUrl,
  classifyMicrophoneError,
  MIC_PERMISSION_GRANTED_MESSAGE,
  MicPermissionView,
} from "./MicPermissionView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("classifyMicrophoneError", () => {
  it("classifies browser-level block, OS-level block, dismissed prompt, hardware missing, and busy device", () => {
    const notAllowed = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
    expect(classifyMicrophoneError(notAllowed, "denied").kind).toBe("blocked_browser");
    expect(classifyMicrophoneError(notAllowed, "granted").kind).toBe("blocked_system");

    const sysDenied = Object.assign(new Error("Permission denied by system"), {
      name: "NotAllowedError",
    });
    expect(classifyMicrophoneError(sysDenied, "prompt").kind).toBe("blocked_system");

    const dismissed = Object.assign(new Error("Permission dismissed"), { name: "NotAllowedError" });
    expect(classifyMicrophoneError(dismissed, "prompt").kind).toBe("dismissed");
    expect(classifyMicrophoneError(dismissed, "denied").kind).toBe("blocked_browser");

    const notFound = Object.assign(new Error("Requested device not found"), {
      name: "NotFoundError",
    });
    expect(classifyMicrophoneError(notFound, "prompt").kind).toBe("not_found");

    const busy = Object.assign(new Error("Could not start audio source"), {
      name: "NotReadableError",
    });
    expect(classifyMicrophoneError(busy, "granted").kind).toBe("device_busy");
  });
});

describe("MicPermissionView", () => {
  function setupNavigator(options: {
    initialState: PermissionState;
    getUserMedia?: () => Promise<MediaStream>;
  }) {
    let currentState: PermissionState = options.initialState;
    const listeners = new Set<() => void>();
    const status = {
      get state() {
        return currentState;
      },
      addEventListener: (_type: string, fn: () => void) => {
        listeners.add(fn);
      },
      removeEventListener: (_type: string, fn: () => void) => {
        listeners.delete(fn);
      },
    };
    const query = vi.fn(async () => status);
    const stopTrack = vi.fn();
    const getUserMedia = vi.fn(
      options.getUserMedia ??
        (async () =>
          ({
            getTracks: () => [{ stop: stopTrack }],
          }) as unknown as MediaStream),
    );
    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: { query },
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    const sendMessage = vi.fn(async () => undefined);
    const tabsCreate = vi.fn(async () => ({ id: 99 }));
    vi.stubGlobal("chrome", {
      runtime: {
        id: "abcdef1234567890",
        sendMessage,
      },
      tabs: {
        create: tabsCreate,
      },
    });
    const setState = (next: PermissionState) => {
      currentState = next;
      for (const fn of listeners) fn();
    };
    return { query, getUserMedia, stopTrack, sendMessage, tabsCreate, setState };
  }

  it("waits for explicit user click when permission state is prompt, then notifies side panel on grant", async () => {
    const env = setupNavigator({ initialState: "prompt" });
    render(
      <ChromeI18nProvider>
        <MicPermissionView />
      </ChromeI18nProvider>,
    );

    const requestBtn = await screen.findByRole("button", {
      name: /请求麦克风权限|Request microphone/i,
    });
    expect(env.getUserMedia).not.toHaveBeenCalled();

    fireEvent.click(requestBtn);
    await waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(env.sendMessage).toHaveBeenCalledWith({ type: MIC_PERMISSION_GRANTED_MESSAGE }),
    );
    expect(env.stopTrack).toHaveBeenCalledTimes(1);
  });

  it("shows 1-click Chrome site settings link when browser blocked mic, and auto-grants once unblocked", async () => {
    const env = setupNavigator({ initialState: "denied" });
    render(
      <ChromeI18nProvider>
        <MicPermissionView />
      </ChromeI18nProvider>,
    );

    const settingsBtn = await screen.findByRole("button", {
      name: /打开扩展权限设置|Open extension site settings/i,
    });
    expect(env.getUserMedia).not.toHaveBeenCalled();

    fireEvent.click(settingsBtn);
    expect(env.tabsCreate).toHaveBeenCalledWith({
      url: buildExtensionMicSettingsUrl(),
      active: true,
    });
    expect(buildExtensionMicSettingsUrl()).toContain("chrome-extension%3A%2F%2Fabcdef1234567890");

    // Simulate user switching Microphone -> Allow in Chrome site settings
    env.setState("granted");
    await waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(env.sendMessage).toHaveBeenCalledWith({ type: MIC_PERMISSION_GRANTED_MESSAGE }),
    );
  });
});
