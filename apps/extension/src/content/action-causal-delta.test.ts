import { afterEach, describe, expect, it, vi } from "vitest";
import { startCausalDeltaCapture } from "./action-causal-delta";
import { NetworkObserver, PAGE_OBSERVER_CHANNEL } from "./network-observer";

describe("startCausalDeltaCapture", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("captures DOM added snippets, toasts, new validation errors, and network responses in one delta", async () => {
    document.body.innerHTML = `
      <div class="error-message">Pre-existing error</div>
      <form>
        <input id="email" aria-label="Email" />
        <span id="email-err"></span>
      </form>
      <div id="host"></div>
    `;
    const observer = new NetworkObserver(performance, window, document, undefined, () => false);
    const capture = startCausalDeltaCapture(document, observer, { quietMs: 20 });
    try {
      const host = document.getElementById("host")!;
      const toast = document.createElement("div");
      toast.setAttribute("role", "alert");
      toast.textContent = "Saved filter successfully";
      host.appendChild(toast);

      const email = document.getElementById("email")!;
      email.setAttribute("aria-invalid", "true");
      email.setAttribute("aria-describedby", "email-err");
      document.getElementById("email-err")!.textContent = "Invalid email format";

      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          source: window,
          data: {
            channel: PAGE_OBSERVER_CHANNEL,
            direction: "observation",
            sequence: 1,
            entry: {
              type: "fetch",
              phase: "response",
              method: "POST",
              url: "https://example.test/api/v1/filter?sort=asc",
              status: 422,
              durationMs: 42.3,
              summary: '{"error":"invalid email"}',
              timestamp: Date.now(),
            },
          },
        }),
      );

      const delta = await capture.collect(120);
      expect(delta.added).toContain("Saved filter successfully");
      expect(delta.toasts).toEqual(["Saved filter successfully"]);
      expect(delta.validationErrors).toEqual(["Invalid email format"]);
      expect(delta.validationErrors).not.toContain("Pre-existing error");
      expect(delta.network).toEqual([
        {
          method: "POST",
          urlPath: "/api/v1/filter?sort=asc",
          status: 422,
          durationMs: 42,
          errorPreview: '{"error":"invalid email"}',
        },
      ]);
    } finally {
      capture.dispose();
      observer.dispose();
    }
  });

  it("ignores DuoFlow extension nodes and sensitive password fields", async () => {
    document.body.innerHTML = `<div id="app"></div>`;
    const observer = new NetworkObserver(performance, window, document, undefined, () => false);
    const capture = startCausalDeltaCapture(document, observer, { quietMs: 20 });
    try {
      const extNode = document.createElement("div");
      extNode.setAttribute("data-duoflow-owned", "1");
      extNode.setAttribute("role", "alert");
      extNode.textContent = "Internal DuoFlow badge";
      document.body.appendChild(extNode);

      const pwd = document.createElement("input");
      pwd.type = "password";
      pwd.textContent = "super-secret";
      document.getElementById("app")!.appendChild(pwd);

      const delta = await capture.collect(80);
      expect(delta.added).toEqual([]);
      expect(delta.toasts).toBeUndefined();
    } finally {
      capture.dispose();
      observer.dispose();
    }
  });

  it("surfaces native HTML5 :invalid constraints and CMS error classes after form submit", async () => {
    document.body.innerHTML = `
      <form id="sub-form">
        <input id="newsletter-email" name="email" type="email" required value="" />
        <button id="sub-btn" type="submit">Subscribe</button>
      </form>
    `;
    const btn = document.getElementById("sub-btn");
    if (!btn) throw new Error("missing button");
    const observer = new NetworkObserver(performance, window, document, undefined, () => false);
    const capture = startCausalDeltaCapture(document, observer, {
      targetElement: btn,
      quietMs: 20,
    });
    try {
      const mageErr = document.createElement("div");
      mageErr.className = "mage-error";
      mageErr.textContent = "This is a required field.";
      document.getElementById("sub-form")?.appendChild(mageErr);

      const delta = await capture.collect(60);
      expect(delta.validationErrors).toEqual(
        expect.arrayContaining(["This is a required field.", expect.stringContaining("email:")]),
      );
    } finally {
      capture.dispose();
      observer.dispose();
    }
  });
});
