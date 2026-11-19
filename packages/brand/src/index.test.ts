import { describe, expect, it } from "vitest";
import {
  openProduct,
  PRODUCT_DESCRIPTION,
  PRODUCT_NAME,
  PRODUCT_NAME_SHORT,
  product,
} from "./index";

describe("brand module", () => {
  it("keeps the name and the short name aligned by default", () => {
    expect(PRODUCT_NAME).toBe("Web Assist");
    expect(PRODUCT_NAME_SHORT).toBe(PRODUCT_NAME);
  });

  it("composes suffixes and details without extra spaces", () => {
    expect(product()).toBe(PRODUCT_NAME);
    expect(product(" 设置")).toBe(`${PRODUCT_NAME} 设置`);
    expect(openProduct()).toBe(`打开 ${PRODUCT_NAME}`);
    expect(openProduct("，就绪")).toBe(`打开 ${PRODUCT_NAME}，就绪`);
  });

  it("keeps a description that reads as a product line", () => {
    expect(PRODUCT_DESCRIPTION.length).toBeGreaterThan(0);
  });
});
