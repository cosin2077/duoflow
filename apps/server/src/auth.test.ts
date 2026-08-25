import { describe, expect, it } from "vitest";

import { authenticate } from "./auth";

const users = [
  { username: "alice", password: "密 码", token: "alice-token" },
  { username: "bob", password: "password", token: "bob-token" },
];

describe("Server authentication", () => {
  it("maps Bearer and Unicode Basic credentials to the same user identity", () => {
    const basic = Buffer.from("alice:密 码", "utf8").toString("base64");

    expect(authenticate("Bearer alice-token", users)?.username).toBe("alice");
    expect(authenticate(`Basic ${basic}`, users)?.username).toBe("alice");
    expect(authenticate("Bearer wrong", users)).toBeUndefined();
    expect(authenticate(undefined, users)).toBeUndefined();
  });
});
