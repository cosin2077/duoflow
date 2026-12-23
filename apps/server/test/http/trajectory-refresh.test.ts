import assert from "node:assert/strict";
import test from "node:test";

test("console refreshes changed conversation details, ignores late reads and reuses unchanged data", async (t) => {
  // No DOM rendering in this test. Only the API base resolver needs the page location.
  Object.assign(globalThis, {
    document: { querySelector: () => null },
    window: { location: { pathname: "/console" } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  });
  const asset = (name: string) =>
    import(new URL("../../assets/console/" + name + ".js", import.meta.url).href);
  const view = await asset("view-trajectories");
  const { api } = await asset("api");
  const id = "conv-demo";
  const refresh = (receivedAt: number, manual = false) =>
    view.refreshTrajectoryDetails([{ id, receivedAt, runCount: receivedAt }], manual, true);
  const doc = (receivedAt: number) => ({
    meta: { receivedAt },
    runs: [{ runId: "run-" + receivedAt }],
  });
  let calls = 0;
  let release: (value: ReturnType<typeof doc>) => void = () => {};
  const delayed = new Promise<ReturnType<typeof doc>>((resolve) => {
    release = resolve;
  });
  const original = api.getTrajectory;
  t.after(() => {
    api.getTrajectory = original;
    view.resetTrajectoriesState();
  });
  api.getTrajectory = async (key: string) => {
    assert.equal(key, id);
    calls++;
    if (calls === 2) return delayed;
    if (calls === 5) throw new Error("offline");
    return doc(calls === 1 ? 1 : 3);
  };
  view.selectTrajectoryId(id);
  assert.deepEqual(await refresh(1, true), []);
  await refresh(1);
  assert.equal(calls, 1);
  const stale = refresh(2);
  await refresh(3);
  release(doc(2));
  await stale;
  await refresh(3);
  assert.equal(calls, 3);
  await refresh(3, true);
  assert.equal(calls, 4);
  assert.equal((await refresh(3, true)).length, 1);
  assert.deepEqual(await refresh(3), []);
  assert.equal(calls, 6);
});
