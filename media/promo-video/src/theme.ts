import { Easing, interpolate } from "remotion";
export const C = {
  paper: "#f7f8fa",
  surface: "#ffffff",
  ink: "#1c1d1f",
  muted: "#707a8b",
  line: "#e1e5ec",
  blue: "#316bfa",
  pale: "#edf2ff",
  dark: "#181b23",
};
export const FONT = 'Inter, "Web Assist Chinese", sans-serif';
export const ease = Easing.bezier(0.16, 1, 0.3, 1);
export const smooth = Easing.bezier(0.4, 0, 0.6, 1);
export const clamp = {
  extrapolateLeft: "clamp",
  extrapolateRight: "clamp",
} as const;
export const ramp = (
  f: number,
  start: number,
  duration: number,
  easing = ease,
) => interpolate(f, [start, start + duration], [0, 1], { ...clamp, easing });
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
