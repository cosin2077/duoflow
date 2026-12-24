import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("isSelectedTrajectoryHiddenByFilter only reports hidden selection in inspector mode", async (t) => {
  Object.assign(globalThis, {
    document: { querySelector: () => null },
    window: { location: { pathname: "/console" } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "window");
  });

  const view = await import(
    new URL("../../assets/console/view-trajectories.js", import.meta.url).href
  );
  const allItems = [{ id: "traj-a" }, { id: "traj-b" }, { id: "traj-c" }];
  const filtered = [{ id: "traj-b" }, { id: "traj-c" }];

  assert.equal(
    view.isSelectedTrajectoryHiddenByFilter({
      rightMode: "inspector",
      selectedId: "traj-a",
      activeFilter: true,
      allItems,
      filtered,
    }),
    true,
  );

  assert.equal(
    view.isSelectedTrajectoryHiddenByFilter({
      rightMode: "inspector",
      selectedId: "traj-b",
      activeFilter: true,
      allItems,
      filtered,
    }),
    false,
  );

  assert.equal(
    view.isSelectedTrajectoryHiddenByFilter({
      rightMode: "analytics",
      selectedId: "traj-a",
      activeFilter: true,
      allItems,
      filtered,
    }),
    false,
  );

  assert.equal(
    view.isSelectedTrajectoryHiddenByFilter({
      rightMode: "compare",
      selectedId: "traj-a",
      activeFilter: true,
      allItems,
      filtered,
    }),
    false,
  );

  assert.equal(
    view.isSelectedTrajectoryHiddenByFilter({
      rightMode: "inspector",
      selectedId: "traj-a",
      activeFilter: false,
      allItems,
      filtered: allItems,
    }),
    false,
  );

  assert.equal(
    view.isSelectedTrajectoryHiddenByFilter({
      rightMode: "inspector",
      selectedId: "traj-deleted",
      activeFilter: true,
      allItems,
      filtered,
    }),
    false,
  );
});

test("view-trajectories filter notice avoids duplicate reset buttons and clears stale notice on selection change", () => {
  const source = readFileSync(
    new URL("../../assets/console/view-trajectories.js", import.meta.url),
    "utf8",
  );

  // Notice banner uses clear-selection instead of duplicating the status bar's reset-filters button
  assert.doesNotMatch(source, /id="tr-reset-notice"/);
  assert.match(source, /id="tr-clear-hidden-selection"/);

  // Inline reset button in status bar is suppressed when filtered list is empty (empty state has #tr-reset-empty)
  assert.match(source, /const showInlineReset = activeFilter && filtered\.length > 0;/);

  // Empty filtered state always preserves filteredEmptyTitle instead of hijacking it with hiddenByFilters
  assert.match(
    source,
    /title:\s*t\("traj\.filteredEmptyTitle"\),\s*\n\s*hint:\s*selectedHiddenByFilter \? t\("traj\.hiddenByFilters"\) : ""/,
  );

  // Both row click and j/k keyboard stepping remove any stale .df-list-notice banner
  const removeCalls = source.match(/listEl\.querySelector\("\.df-list-notice"\)\?\.remove\(\);/g);
  assert.equal(removeCalls?.length, 2);

  // Switching to analytics re-renders the list so the notice and stale selection clear immediately
  assert.match(
    source,
    /#tr-open-analytics[\s\S]*?state\.rightMode = "analytics";[\s\S]*?renderListOnly\(container, activeCtx\);/,
  );
});
