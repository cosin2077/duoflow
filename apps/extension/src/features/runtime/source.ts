import { RuntimeTaskSchema } from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";

export const chromeRuntimeTaskSource = {
  async list() {
    return RuntimeTaskSchema.array().parse(
      await createChromeRpcClient().call("runtime.task.list", {}),
    );
  },
  async cancel(id: string) {
    return Boolean(await createChromeRpcClient().call("runtime.task.cancel", { id }));
  },
  async setEnabled(id: string, enabled: boolean) {
    const value = await createChromeRpcClient().call("runtime.task.enabled", { id, enabled });
    return value === undefined ? undefined : RuntimeTaskSchema.parse(value);
  },
};
