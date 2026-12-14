import type { ConversationId, ShortcutSettings } from "@duoflow/contracts";
import { type RefObject, useCallback, useRef, useState } from "react";
import type { ArtifactSource } from "../../features/artifacts/source";
import type {
  NormalizedCaptureRegion,
  ScreenshotCaptureSource,
  ScreenshotFrame,
} from "../../features/capture/source";
import type { PageToast } from "../../features/notifications/page-toasts";
import type { SidePanelIntent } from "../../platform/side-panel-intent";
import { buildArtifactComposeIntent } from "./overlay-helpers";

export interface UseRegionCaptureOptions {
  rootRef: RefObject<HTMLDivElement | null>;
  capture: ScreenshotCaptureSource | undefined;
  artifacts: ArtifactSource | undefined;
  isPageHidden: () => boolean;
  screenshotMode: ShortcutSettings["screenshotMode"];
  pushPageToast: (kind: PageToast["kind"], title: string) => void;
  triggerOpenSidePanel: (intent?: SidePanelIntent, stagedNotice?: string) => Promise<boolean>;
}

export function useRegionCapture({
  rootRef,
  capture,
  artifacts,
  isPageHidden,
  screenshotMode,
  pushPageToast,
  triggerOpenSidePanel,
}: UseRegionCaptureOptions) {
  const [captureFrame, setCaptureFrame] = useState<ScreenshotFrame>();
  const [captureBusy, setCaptureBusy] = useState(false);
  const pendingCaptureMeta = useRef<{ captureId?: string; conversationId?: ConversationId }>({});
  const captureActiveRef = useRef(false);

  const beginRegionCapture = useCallback(
    async (meta?: { captureId?: string; conversationId?: ConversationId }) => {
      if (captureActiveRef.current || isPageHidden() || !capture) return;
      captureActiveRef.current = true;
      pendingCaptureMeta.current = meta ?? {};
      const rootNode = rootRef.current?.getRootNode();
      const host =
        rootNode instanceof ShadowRoot && rootNode.host instanceof HTMLElement
          ? rootNode.host
          : undefined;
      const previousVisibility = host?.style.visibility;
      if (host) host.style.visibility = "hidden";
      let opened = false;
      try {
        const frame = await capture.capture(screenshotMode);
        if (!isPageHidden()) {
          setCaptureFrame(frame);
          opened = true;
        }
      } catch (cause) {
        pushPageToast(
          "error",
          cause instanceof Error ? cause.message : "无法开始截图，请检查页面权限后重试",
        );
      } finally {
        if (host) host.style.visibility = previousVisibility ?? "";
        if (!opened) captureActiveRef.current = false;
      }
    },
    [capture, isPageHidden, pushPageToast, rootRef, screenshotMode],
  );

  const closeRegionCapture = useCallback(() => {
    setCaptureFrame(undefined);
    setCaptureBusy(false);
    captureActiveRef.current = false;
    pendingCaptureMeta.current = {};
  }, []);

  const runCaptureAction = useCallback(
    (region: NormalizedCaptureRegion, action: (file: File) => Promise<void> | void) => {
      if (!captureFrame || !capture || captureBusy) return;
      setCaptureBusy(true);
      void capture
        .crop(captureFrame, region)
        .then((file) => action(file))
        .catch((cause: unknown) =>
          pushPageToast("error", cause instanceof Error ? cause.message : "截图处理失败"),
        )
        .finally(() => setCaptureBusy(false));
    },
    [capture, captureBusy, captureFrame, pushPageToast],
  );

  const handleCaptureCopy = useCallback(
    (region: NormalizedCaptureRegion) => {
      runCaptureAction(region, async (file) => {
        await capture?.copy(file);
        closeRegionCapture();
        pushPageToast("success", "截图已复制到剪贴板");
      });
    },
    [capture, closeRegionCapture, pushPageToast, runCaptureAction],
  );

  const handleCaptureDownload = useCallback(
    (region: NormalizedCaptureRegion) => {
      runCaptureAction(region, (file) => {
        capture?.download(file);
        closeRegionCapture();
        pushPageToast("success", "截图已下载");
      });
    },
    [capture, closeRegionCapture, pushPageToast, runCaptureAction],
  );

  const handleCaptureAttach = useCallback(
    (region: NormalizedCaptureRegion) => {
      runCaptureAction(region, async (file) => {
        if (!artifacts) throw new Error("附件存储不可用");
        const created = await artifacts.create(file);
        closeRegionCapture();
        const { intent, stagedNotice } = buildArtifactComposeIntent({
          artifactId: created.id,
          label: file.name,
        });
        await triggerOpenSidePanel(intent, stagedNotice);
      });
    },
    [artifacts, closeRegionCapture, runCaptureAction, triggerOpenSidePanel],
  );

  return {
    captureFrame,
    captureBusy,
    captureActiveRef,
    beginRegionCapture,
    closeRegionCapture,
    handleCaptureCopy,
    handleCaptureDownload,
    handleCaptureAttach,
  };
}
