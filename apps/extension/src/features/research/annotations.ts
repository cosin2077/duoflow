import {
  type AnnotationColor,
  domainError,
  type PageAnnotationPresentation,
} from "@duoflow/contracts";

export const V3_ANNOTATION_COLORS = ["yellow", "green", "blue", "pink"] as const;

export type V3AnnotationColor = (typeof V3_ANNOTATION_COLORS)[number];

export function requireV3Color(color: AnnotationColor): V3AnnotationColor {
  if (color === "red") {
    throw domainError(
      "INVALID_MESSAGE",
      `标注颜色不支持 red；可用颜色：${V3_ANNOTATION_COLORS.join("、")}`,
    );
  }
  return color;
}

const RESOLVED_COLOR_BY_V3: Record<PageAnnotationPresentation["color"], V3AnnotationColor> = {
  auto: "yellow",
  yellow: "yellow",
  green: "green",
  blue: "blue",
  pink: "pink",
};

export function resolveAnnotationColor(
  color: PageAnnotationPresentation["color"],
): V3AnnotationColor {
  return RESOLVED_COLOR_BY_V3[color];
}
