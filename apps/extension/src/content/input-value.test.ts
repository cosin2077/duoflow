import { describe, expect, it } from "vitest";
import { constrainedInputHint, formatConstrainedInput } from "./input-value";

describe("formatConstrainedInput", () => {
  it("turns 12-hour clock text into the time control value", () => {
    expect(formatConstrainedInput("time", "7:30 PM")).toBe("19:30");
    expect(formatConstrainedInput("time", "12:05 am")).toBe("00:05");
    expect(formatConstrainedInput("time", "09:00")).toBe("09:00");
    expect(formatConstrainedInput("time", "7:30:05 PM")).toBe("19:30:05");
  });

  it("normalizes date, month, week, number, and color values", () => {
    expect(formatConstrainedInput("date", "11/15/2026")).toBe("2026-11-15");
    expect(formatConstrainedInput("datetime-local", "2026-11-15 19:30:00")).toBe(
      "2026-11-15T19:30",
    );
    expect(formatConstrainedInput("month", "2026-11-15")).toBe("2026-11");
    expect(formatConstrainedInput("week", "2026-W3")).toBe("2026-W03");
    expect(formatConstrainedInput("number", "1,250.5", { step: "0.1" })).toBe("1250.5");
    expect(formatConstrainedInput("color", "#ABC")).toBe("#aabbcc");
  });

  it("leaves ordinary text and unrecognized clock text unchanged", () => {
    expect(formatConstrainedInput("text", "7:30 PM")).toBe("7:30 PM");
    expect(formatConstrainedInput("time", "evening")).toBe("evening");
  });

  it("describes the accepted shape and the field bounds", () => {
    expect(constrainedInputHint("time", { min: "11:00", max: "21:00" })).toBe(
      "HH:mm or HH:mm:ss; min 11:00, max 21:00",
    );
  });
});
