import { afterEach, describe, expect, it } from "vitest";

import { readingAidContextFromRange } from "./reading-aid-context";

afterEach(() => {
  document.body.replaceChildren();
});

describe("readingAidContextFromRange", () => {
  it("collects a bounded paragraph and nearby text around a unique selection", () => {
    document.body.innerHTML = "<p>Prefix text. Selected term has context after it.</p>";
    const paragraph = document.querySelector("p");
    const text = paragraph?.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture text missing");
    const selected = "Selected term";
    const start = text.data.indexOf(selected);
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + selected.length);

    expect(readingAidContextFromRange(range)).toMatchObject({
      before: "Prefix text. ",
      after: " has context after it.",
      paragraph: "Prefix text. Selected term has context after it.",
    });
  });

  it("skips page context when the block contains or sits inside credential-labelled fields", () => {
    document.body.innerHTML =
      '<p><span aria-label="API key">selected</span><input type="password"></p>';
    const text = document.querySelector("span")?.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture text missing");
    const range = document.createRange();
    range.selectNodeContents(text);

    expect(readingAidContextFromRange(range)).toBeUndefined();
  });

  it("does not inspect extension-owned page UI", () => {
    document.body.innerHTML = "<div data-web-assist-root><p>selected</p></div>";
    const text = document.querySelector("p")?.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture text missing");
    const range = document.createRange();
    range.selectNodeContents(text);

    expect(readingAidContextFromRange(range)).toBeUndefined();
  });
});
