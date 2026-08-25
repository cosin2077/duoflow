import path from "node:path";

import { describe, expect, it } from "vitest";

import { originStorageSegment, storagePaths, userStorageSegment } from "./storage";

describe("Server storage isolation", () => {
  it("uses readable hashed user directories and never shares data paths", () => {
    expect(userStorageSegment("Alice Zhang")).toMatch(/^Alice Zhang--[0-9a-f]{12}$/u);
    const alice = storagePaths("/srv/web-assist", "alice");
    const bob = storagePaths("/srv/web-assist", "bob");

    expect(alice.base).not.toBe(bob.base);
    expect(alice.base).toContain(path.join("web-assist-data", "users", "alice--"));
  });

  it("keeps origins distinct even when their readable sanitized values collide", () => {
    const first = originStorageSegment("https://example.com/a:b");
    const second = originStorageSegment("https://example.com/a/b");

    expect(first).not.toBe(second);
    expect(first).toMatch(/--[0-9a-f]{12}$/u);
    expect(second).toMatch(/--[0-9a-f]{12}$/u);
  });
});
