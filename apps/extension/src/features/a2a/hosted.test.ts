import { SettingsSnapshotSchema } from "@duoflow/contracts";
import { expect, it, vi } from "vitest";
import { remoteControlConnectionFingerprint } from "../../platform/storage/settings";
import { hostedTasks } from "./hosted";

it("does not submit after revocation, stale settings or selection of the controller", async () => {
  const server = {
    url: "https://example.test/duoflow",
    authMode: "token" as const,
    username: "",
    password: "",
    token: crypto.randomUUID(),
  };
  const connection = await remoteControlConnectionFingerprint(server);
  const build = (enabled: boolean) =>
    SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      services: { server },
      permissions: {
        remoteControl: { enabled, acknowledgedAt: 1, connectionFingerprint: connection },
      },
    });
  const load = vi.fn(async () => build(true));
  const storage = {
    get: async (key: string) => ({ [key]: "extension:local" }),
  } as unknown as chrome.storage.StorageArea;
  const fetcher = vi.fn(async () =>
    Response.json({
      nodes: [
        { clientId: "extension:local", clientName: "local" },
        { clientId: "other", clientName: "remote" },
      ],
      tasks: [],
    }),
  );
  const invoke = hostedTasks(load, storage, "extension", fetcher);
  const request = {
    action: "send" as const,
    messageId: crypto.randomUUID(),
    clientId: "other",
    url: "https://example.test/",
    text: "work",
    connection,
  };
  await expect(invoke({ ...request, connection: "obsolete" })).rejects.toMatchObject({
    code: "PERMISSION_DENIED",
  });
  expect(fetcher).not.toHaveBeenCalled();
  await expect(invoke({ ...request, clientId: "extension:local" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  load.mockResolvedValueOnce(build(true)).mockResolvedValueOnce(build(false));
  await expect(invoke(request)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
