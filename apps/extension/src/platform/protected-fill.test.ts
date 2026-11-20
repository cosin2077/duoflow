import { describe, expect, it, vi } from "vitest";
import { fieldValue, isSensitiveField } from "../content/redaction";
import {
  executeProtectedFieldFill,
  fillProtectedFieldsInTab,
  PROTECTED_FIELD_FILL_MESSAGE,
  PROTECTED_FILLED_ATTRIBUTE,
} from "./protected-fill";

describe("protected field direct fill", () => {
  it("fills unique visible password inputs, marks them for redaction, and rejects mismatched URLs", () => {
    const input = document.createElement("input");
    input.type = "password";
    input.id = "secret-pwd";
    document.body.append(input);
    vi.spyOn(input, "getClientRects").mockReturnValue([
      { left: 0, top: 0, width: 100, height: 24 } as DOMRect,
    ] as unknown as DOMRectList);
    try {
      expect(
        executeProtectedFieldFill(document, "https://other.example/login", [
          { fieldId: "pwd", selector: "#secret-pwd", value: "top-secret" },
        ]),
      ).toEqual({ ok: false, error: "密码目标页面已变化，请重新提问" });
      expect(input.value).toBe("");

      const ok = executeProtectedFieldFill(document, window.location.href, [
        { fieldId: "pwd", selector: "#secret-pwd", value: "top-secret" },
      ]);
      expect(ok).toEqual({ ok: true, filled: ["pwd"] });
      expect(input.value).toBe("top-secret");
      expect(input.getAttribute(PROTECTED_FILLED_ATTRIBUTE)).toBe("true");
      expect(isSensitiveField(input)).toBe(true);
      expect(fieldValue(input)).toBe("[redacted]");
    } finally {
      input.remove();
    }
  });

  it("delivers protected fields directly to the exact tab/documentId and wipes payload memory", async () => {
    let observedPayload: unknown;
    const sendMessage = vi.fn(
      async (_tabId: number, payload: { fields: Array<{ value: string }> }) => {
        observedPayload = structuredClone(payload);
        return { ok: true, filled: ["pwd"] };
      },
    );
    vi.stubGlobal("chrome", { tabs: { sendMessage } });
    try {
      const filled = await fillProtectedFieldsInTab(
        {
          tabId: 12,
          frameId: 0,
          documentId: "internal-doc",
          chromeDocumentId: "chrome-doc-uuid",
          url: "https://bank.example/login",
        },
        [{ fieldId: "pwd", selector: "#pwd", value: "my-canary-password" }],
      );
      expect(filled).toEqual(["pwd"]);
      expect(observedPayload).toEqual({
        type: PROTECTED_FIELD_FILL_MESSAGE,
        expectedUrl: "https://bank.example/login",
        fields: [{ fieldId: "pwd", selector: "#pwd", value: "my-canary-password" }],
      });
      expect(sendMessage).toHaveBeenCalledWith(12, expect.any(Object), {
        frameId: 0,
        documentId: "chrome-doc-uuid",
      });
      // Payload object passed to chrome.tabs.sendMessage has its plaintext wiped in finally.
      const sentArg = sendMessage.mock.calls[0]?.[1] as { fields: Array<{ value: string }> };
      expect(sentArg.fields[0]?.value).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
