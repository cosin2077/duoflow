import { type ArtifactId, createId } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { SteeringQueue } from "./steering";

describe("SteeringQueue", () => {
  it("drains text-only instructions without attachments", () => {
    const steering = new SteeringQueue();
    steering.push("补充一");

    expect(steering.drain()).toMatchObject([{ message: "补充一", artifactIds: [] }]);
  });

  it("keeps the attachments of a steering message that carried files", () => {
    const steering = new SteeringQueue();
    const artifactId = createId("artifact");

    steering.push("结合截图检查", undefined, [artifactId]);

    expect(steering.drain()).toMatchObject([
      { message: "结合截图检查", artifactIds: [artifactId as ArtifactId] },
    ]);
  });

  it("ignores blank steering text but keeps an attachment-only instruction", () => {
    const steering = new SteeringQueue();
    const artifactId = createId("artifact");

    steering.push("   ");
    steering.push("", undefined, [artifactId]);

    expect(steering.drain()).toMatchObject([
      { message: "请分析这些附件", artifactIds: [artifactId as ArtifactId] },
    ]);
  });
});
