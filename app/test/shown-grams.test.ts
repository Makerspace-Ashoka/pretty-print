import { describe, expect, it } from "vitest";

import { shownGrams } from "@shared/history";

describe("shownGrams", () => {
  it("shows what a run used when it says", () => {
    expect(shownGrams({ status: "cancelled", gramsUsed: 4.2, gramsEstimated: 10.9 })).toEqual({ grams: 4.2, estimated: false });
  });

  it("shows the slicer's estimate for a run that did not say what it used", () => {
    expect(shownGrams({ status: "printed", gramsUsed: null, gramsEstimated: 10.9 })).toEqual({ grams: 10.9, estimated: true });
    expect(shownGrams({ status: "failed", gramsUsed: null, gramsEstimated: 10.9 })).toEqual({ grams: 10.9, estimated: true });
  });

  it("shows no weight for a cancelled run with only an estimate", () => {
    expect(shownGrams({ status: "cancelled", gramsUsed: null, gramsEstimated: 10.9 })).toBeNull();
  });

  it("shows none when nothing is known", () => {
    expect(shownGrams({ status: "printed", gramsUsed: null, gramsEstimated: null })).toBeNull();
  });
});
