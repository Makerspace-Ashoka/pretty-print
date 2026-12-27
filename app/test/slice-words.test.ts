import { describe, expect, it } from "vitest";

import { sliceFailure, sliceWarnings } from "@shared/slice-words";

describe("what the slicer said", () => {
  it("puts warnings in words, each once", () => {
    expect(sliceWarnings([{ msg: "bed_temperature_too_high_than_filament" }, { text: "Floating regions" }, { text: "Floating regions" }, { msg: "some_new_key" }])).toEqual([
      "The bed is hotter than this filament likes: it may soften and come loose.",
      "Floating regions",
      "Some new key.",
    ]);
    expect(sliceWarnings(null)).toEqual([]);
  });

  it("says why a slice failed, from the slicer's error lines when the reason is only an exit code", () => {
    expect(sliceFailure("Part of the plate is out of reach.", "x")).toBe("Part of the plate is out of reach.");
    expect(sliceFailure("Slicer exited with 1", "[2026] [0x1] [error] [A.cpp:1 f] Object 'a' has no contact with the build plate.\nSlicing stopped.")).toBe(
      "Object 'a' has no contact with the build plate.",
    );
    expect(sliceFailure("Slicer exited with 1", "Slicing stopped.")).toBe("Slicing stopped.");
    expect(sliceFailure(null, null)).toBeNull();
  });
});
