import { describe, expect, it } from "vitest";

import { packFilaments } from "@client/pages/plate-builder/filaments";
import { addCopies, mixedParts, patchOwn, plainLayout, renumberLayout, roomiest, setSlot, slotOf, slotsOn, splitLayout, startLayout, type Layout } from "@client/pages/plate-builder/layout";
import type { PlateFilament } from "@shared/api";
import { clampColour, colourOfCopy } from "@shared/plate-filaments";
import { DEFAULT_SETTINGS, ObjectSettingsSchema, effectiveSettings, objectOverrides, toBambuOverrides, towerClash } from "@shared/print-settings";

const plate = (): Layout => startLayout([{ id: "a", copies: 3 }, { id: "b", copies: 1 }]);
const slots = (l: Layout) => l.copies.map((c) => slotOf(l, c));
const ids = (...list: string[]) => new Set(list);
const fil = (colourName: string): PlateFilament => ({ material: "PLA", colourName, colourHex: "#000000", profile: "p", spoolColourId: null, tray: null, extruder: null });

describe("an object's own settings", () => {
  it("writes only what it changes, and beats the plate", () => {
    expect(objectOverrides(DEFAULT_SETTINGS, { infillDensity: 60, support: "tree" })).toEqual({ sparse_infill_density: "60%", enable_support: "1", support_type: "tree(auto)" });
    expect(objectOverrides(DEFAULT_SETTINGS, {})).toBeNull();
    expect(objectOverrides(DEFAULT_SETTINGS, null)).toBeNull();
    expect(effectiveSettings(DEFAULT_SETTINGS, { wallLoops: 6 })).toEqual({ ...DEFAULT_SETTINGS, wallLoops: 6 });
  });
  it("lets go of a support style of the other kind", () => {
    const global = { ...DEFAULT_SETTINGS, support: "auto" as const, supportStyle: "snug" as const };
    expect(objectOverrides(global, { support: "tree" })).toMatchObject({ support_type: "tree(auto)", support_style: "default" });
    expect(objectOverrides(global, { wallLoops: 3 })).toEqual({ wall_loops: "3" });
  });
  it("leaves the plate's own keys as they were", () => {
    expect(toBambuOverrides(DEFAULT_SETTINGS)).toEqual({
      wall_loops: "2", top_shell_layers: "5", bottom_shell_layers: "3", sparse_infill_density: "15%", sparse_infill_pattern: "grid", enable_support: "0",
      support_threshold_angle: "30", support_on_build_plate_only: "0", brim_type: "auto_brim", brim_width: "5", raft_layers: "0",
    });
  });
  it("takes no setting only a whole plate can have", () => {
    expect(ObjectSettingsSchema.safeParse({ infillDensity: 40 }).success).toBe(true);
    for (const bad of [{ primeTower: false }, { featureFilaments: {} }, { interlocking: true }, { infillDensity: 400 }]) expect(ObjectSettingsSchema.safeParse(bad).success).toBe(false);
  });
  it("changes the picked copies only, and follows the plate again once it matches", () => {
    const l = patchOwn(plate(), ids("a#2"), { infillDensity: 60, wallLoops: 4 }, DEFAULT_SETTINGS);
    expect(l.copies.map((c) => c.own)).toEqual([undefined, { infillDensity: 60, wallLoops: 4 }, undefined, undefined]);
    const back = patchOwn(l, ids("a#2"), { infillDensity: DEFAULT_SETTINGS.infillDensity, wallLoops: undefined }, DEFAULT_SETTINGS);
    expect(back.copies[1]).not.toHaveProperty("own");
  });
  it("keeps an own value the plate comes to share", () => {
    const l = patchOwn(plate(), ids("a#2"), { infillDensity: 60 }, DEFAULT_SETTINGS);
    expect(patchOwn(l, ids("a#2"), { wallLoops: 9 }, { ...DEFAULT_SETTINGS, infillDensity: 60 }).copies[1]!.own).toEqual({ infillDensity: 60, wallLoops: 9 });
  });
  it("says when objects can't share a prime tower", () => {
    const s = DEFAULT_SETTINGS;
    expect(towerClash([s, { ...s, layerHeight: 0.2 }], 0.2)).toBeNull();
    expect(towerClash([s, { ...s, layerHeight: 0.12 }], 0.2)).toMatch(/same layer height/);
    expect(towerClash([s, { ...s, raftLayers: 2 }], 0.2)).toMatch(/raft/);
  });
  it("lays out with room for any object's supports and the widest brim", () => {
    expect(roomiest(DEFAULT_SETTINGS, [undefined, { support: "tree" }, { brim: "outer_only", brimWidth: 12 }])).toMatchObject({ support: "tree", brim: "outer_only", brimWidth: 12 });
    expect(roomiest(DEFAULT_SETTINGS, [undefined])).toEqual(DEFAULT_SETTINGS);
  });
});

describe("an object's own slot", () => {
  it("changes one copy, and is the part's once every copy has it", () => {
    const one = setSlot(plate(), ids("a#2"), 2);
    expect(slots(one)).toEqual([1, 2, 1, 1]);
    expect([...mixedParts(one)]).toEqual(["a"]);
    const all = setSlot(one, ids("a#1", "a#3"), 2);
    expect(slots(all)).toEqual([2, 2, 2, 1]);
    expect(all.paint.a!.colour!.base).toBe(2);
    expect(all.copies.some((c) => c.slot)).toBe(false);
    expect(setSlot(all, ids("a#1"), 2)).toBe(all);
  });
  it("counts the slots really printed in, not a part's no copy is on", () => {
    const l = setSlot(setSlot(setSlot(plate(), ids("a#1"), 2), ids("a#2"), 3), ids("a#3", "b#1"), 3);
    expect(slotsOn(l)).toEqual([2, 3]);
  });
  it("moves with the boxes, paint too", () => {
    const l = setSlot(plate(), ids("a#2"), 2);
    const painted: Layout = { ...l, paint: { ...l.paint, a: { enforce: [], block: [], colour: { base: 1, slots: { "1": [7], "2": [8] } } } } };
    const moved = renumberLayout(painted, new Map([[1, 3], [2, 1]]));
    expect(slots(moved)).toEqual([3, 1, 3, 3]);
    // Painted in the part's own slot: hidden on its own copies, seen on the other one, so it stays.
    expect(moved.paint.a!.colour!.slots).toEqual({ "3": [7], "1": [8] });
  });
  it("goes with splits, new copies and one-colour printers", () => {
    const l = patchOwn(setSlot(plate(), ids("a#2"), 2), ids("a#2"), { wallLoops: 5 }, DEFAULT_SETTINGS);
    const split = splitLayout(l, "a", ["p", "q"], {});
    expect(split.copies.filter((c) => c.n === 2 && c.partId !== "b").map((c) => [c.slot, c.own])).toEqual([[2, { wallLoops: 5 }], [2, { wallLoops: 5 }]]);
    expect(slots(addCopies(l, "a", [4]))).toEqual([1, 2, 1, 1, 1]);
    const plain = plainLayout(l);
    expect(slots(plain)).toEqual([1, 1, 1, 1]);
    expect(plain.copies[1]!.own).toEqual({ wallLoops: 5 });
  });
  it("saves only the boxes the copies print in", () => {
    const l = setSlot(setSlot(plate(), ids("a#1", "b#1"), 2), ids("a#2", "a#3"), 4);
    const packed = packFilaments(["R", "G", "B", "W"].map(fil), l.paint, true, slotsOn(l), mixedParts(l));
    expect(packed.filaments.map((f) => f.colourName)).toEqual(["G", "W"]);
    expect([packed.slotMap.get(2), packed.slotMap.get(4)]).toEqual([1, 2]);
  });
  it("keeps paint in the part's own slot only when a copy shows it", () => {
    const colour = { base: 1, slots: { "1": [3], "2": [4] } };
    expect(clampColour(colour, 2)!.slots).toEqual({ "2": [4] });
    expect(clampColour(colour, 2, true)!.slots).toEqual(colour.slots);
    expect(colourOfCopy(colour, 2)).toEqual({ base: 2, slots: colour.slots });
    expect(colourOfCopy(undefined, 1)).toBeUndefined();
  });
});
