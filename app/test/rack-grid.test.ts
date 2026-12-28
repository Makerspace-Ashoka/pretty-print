import { describe, expect, it } from "vitest";

import { rackGrid } from "@client/pages/plate/send-rows";

describe("rackGrid", () => {
  it("leaves the empty slot where it is instead of moving the rest up", () => {
    // Both carriages, then rack slots 1, 3, 4, 5 and 6: slot 2 (0x11) is empty.
    const options = [{ id: 0, rack: false }, { id: 1, rack: false }, ...[0x10, 0x12, 0x13, 0x14, 0x15].map((id) => ({ id, rack: true }))];
    expect(rackGrid(options).map((o) => o?.id ?? null)).toEqual([0x10, null, 0x12, 0x13, 0x14, 0x15]);
  });

  it("draws six empty slots when nothing is in the rack", () => {
    expect(rackGrid([{ id: 0, rack: false }])).toEqual([null, null, null, null, null, null]);
  });
});
