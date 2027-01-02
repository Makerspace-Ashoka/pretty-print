import { describe, expect, it } from "vitest";

import { fillOf, gramsLeft, gramsText, hasQuota, isOver, limitOf, type Quota } from "@shared/quota";

const q = (o: Partial<Quota> = {}): Quota => ({ used: 0, limit: 120, defaultLimit: 120, custom: false, off: false, ...o });

describe("filament limits", () => {
  it("only members have one", () => {
    expect(hasQuota("member")).toBe(true);
    expect(hasQuota("maker")).toBe(false);
    expect(hasQuota("admin")).toBe(false);
    expect(hasQuota(null)).toBe(false);
  });

  it("limitOf: default, own number, off, and none for makers and admins", () => {
    expect(limitOf("member", null, false, 120)).toBe(120);
    expect(limitOf("member", 50, false, 120)).toBe(50);
    expect(limitOf("member", 0, false, 120)).toBe(0);
    expect(limitOf("member", 50, true, 120)).toBeNull();
    expect(limitOf("maker", 50, false, 120)).toBeNull();
    expect(limitOf("admin", null, false, 120)).toBeNull();
  });

  it("gramsLeft goes negative when over, and is null with no limit", () => {
    expect(gramsLeft(q({ used: 84 }))).toBe(36);
    expect(gramsLeft(q({ used: 155 }))).toBe(-35);
    expect(gramsLeft(q({ limit: null, used: 10 }))).toBeNull();
  });

  it("isOver only when used is past the limit", () => {
    expect(isOver(q({ used: 120 }))).toBe(false);
    expect(isOver(q({ used: 121 }))).toBe(true);
    expect(isOver(q({ limit: null, used: 9999 }))).toBe(false);
  });

  it("fillOf is 0 to 1, 1 when over, null with no limit", () => {
    expect(fillOf(q({ used: 60 }))).toBe(0.5);
    expect(fillOf(q({ used: 500 }))).toBe(1);
    expect(fillOf(q({ used: 0 }))).toBe(0);
    expect(fillOf(q({ limit: 0, used: 0 }))).toBe(0);
    expect(fillOf(q({ limit: 0, used: 3 }))).toBe(1);
    expect(fillOf(q({ limit: null }))).toBeNull();
  });

  it("gramsText rounds to whole grams with a real minus", () => {
    expect(gramsText(84)).toBe("84 g");
    expect(gramsText(83.6)).toBe("84 g");
    expect(gramsText(-35)).toBe("−35 g");
    expect(gramsText(0)).toBe("0 g");
  });
});
