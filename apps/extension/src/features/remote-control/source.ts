import { createChromeRpcClient } from "../../platform/messaging/client";

const background = createChromeRpcClient();

export const chromeRemoteControlSource = {
  status: () => background.call("remote-control.status", {}),
  pull: () => background.call("remote-control.pull", {}),
};
