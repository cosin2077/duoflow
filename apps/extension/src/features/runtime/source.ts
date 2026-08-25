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
};
