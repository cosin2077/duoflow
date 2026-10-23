import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const surfacesCss = readFileSync(resolve(__dirname, "../../styles/surfaces.css"), "utf8");

describe("settings switch and accordion motion rules", () => {
  describe("Switch A (.wa-switch / .wa-switch-track - used by '显示用量总览')", () => {
    it("provides synchronized background-color and transform transitions", () => {
      // Track must transition background-color in sync with thumb
      expect(surfacesCss).toMatch(
        /\.wa-switch-track\s*\{[^}]*transition:\s*background-color 160ms var\(--wa-ease-out\);/s,
      );
      // Thumb must transition transform
      expect(surfacesCss).toMatch(
        /\.wa-switch-track::after\s*\{[^}]*transition:\s*transform 160ms var\(--wa-ease-out\);/s,
      );
      // Checked state must translate thumb
      expect(surfacesCss).toMatch(
        /\.wa-switch input:checked \+ \.wa-switch-track::after\s*\{[^}]*transform:\s*translateX\(16px\);/s,
      );
    });
  });

  describe("Switch B (.wa-switch-line input[role=\"switch\"] - used by '页面源码')", () => {
    it("resets appearance with webkit prefix, defines track background transition and thumb motion", () => {
      // Must reset appearance including -webkit-appearance for Chromium/WebKit
      expect(surfacesCss).toMatch(
        /\.wa-switch-line input\[role="switch"\]\s*\{[^}]*-webkit-appearance:\s*none;[^}]*appearance:\s*none;/s,
      );
      // Track must transition background-color over 180ms
      expect(surfacesCss).toMatch(
        /\.wa-switch-line input\[role="switch"\]\s*\{[^}]*transition:\s*background-color 180ms var\(--wa-ease-out\)/s,
      );
      // Thumb pseudo-element must have transition transform over 180ms
      expect(surfacesCss).toMatch(
        /\.wa-switch-line input\[role="switch"\]::before\s*\{[^}]*transition:\s*transform 180ms var\(--wa-ease-out\);/s,
      );
      // Checked state must translate thumb
      expect(surfacesCss).toMatch(
        /\.wa-switch-line input\[role="switch"\]:checked::before\s*\{[^}]*transform:\s*translateX\(18px\);/s,
      );
    });
  });

  describe("Settings foldable sections height motion", () => {
    it("enables keyword size interpolation on details container", () => {
      // Container must enable keyword interpolation for block-size: 0 <-> auto transition
      expect(surfacesCss).toMatch(
        /\.wa-capability-advanced[^{]*\{[^}]*interpolate-size:\s*allow-keywords;/s,
      );
    });

    it("configures closed and open ::details-content states with block-size and opacity transitions", () => {
      // Closed state: block-size 0, opacity 0, overflow clip, transition block-size & opacity
      expect(surfacesCss).toMatch(
        /::details-content\s*\{[^}]*block-size:\s*0;[^}]*opacity:\s*0;[^}]*overflow:\s*clip;[^}]*transition:[^}]*block-size 180ms var\(--wa-ease-out\)[^}]*opacity 180ms var\(--wa-ease-out\)/s,
      );
      // Open state: block-size auto, opacity 1
      expect(surfacesCss).toMatch(
        /\[open\]::details-content\s*\{[^}]*block-size:\s*auto;[^}]*opacity:\s*1;/s,
      );
    });
  });
});
