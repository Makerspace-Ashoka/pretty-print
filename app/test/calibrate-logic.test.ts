import { describe, expect, it } from "vitest";

import { anyLive, calibrationInput, chosenWords, defaultTray, fitWords, ownModelOf, parseRange, rangeText, runAction, stepWords, trayBlock } from "../src/client/pages/printer/calibrate-logic";
import type { TrayView } from "../src/shared/profiles";

const tray = (n: number, type: string | null, colourHex: string | null, match: TrayView["match"] = null, extruder: number | null = null): TrayView => ({
  tray: n,
  label: `AMS 1 · ${n + 1}`,
  type,
  colourHex,
  colourStops: null,
  colourName: null,
  extruder,
  infoIdx: null,
  match,
});

const pla = { id: "p1", filamentType: "PLA", colours: [{ id: "c-red", colourId: "red" }, { id: "c-blue", colourId: "#3B7DD8" }] };

describe("defaultTray", () => {
  it("takes the tray matched to the profile and colour", () => {
    const trays = [tray(0, "PLA", "#FF0000", { profileId: "p1", profileName: "PLA", colourId: null, how: "id" }), tray(1, "PLA", "#C12E1F", { profileId: "p1", profileName: "PLA", colourId: "red", how: "id" })];
    expect(defaultTray(trays, pla, "c-red")).toBe(1);
    expect(defaultTray(trays, pla, null)).toBe(0);
  });
  it("falls back to the profile in the nearest colour, then the material", () => {
    const trays = [tray(0, "PLA", "#000000", { profileId: "p1", profileName: "PLA", colourId: "black", how: "picked" }), tray(1, "PLA", "#3B7DD8")];
    expect(defaultTray(trays, pla, "c-blue")).toBe(0);
    expect(defaultTray([tray(0, "PLA", "#000000"), tray(1, "PLA", "#3A7CD0"), tray(2, "PETG", "#3B7DD8")], pla, "c-blue")).toBe(1);
  });
  it("never picks an empty slot or another material", () => {
    expect(defaultTray([tray(0, null, null), tray(1, "PETG", "#FF0000")], pla, "c-red")).toBeNull();
    expect(defaultTray([tray(0, "PLA", null)], null, null)).toBeNull();
  });
});

describe("trays and nozzles", () => {
  it("says why a tray can't be used", () => {
    expect(trayBlock({ type: null }, pla)).toBe("Empty.");
    expect(trayBlock({ type: "PETG" }, pla)).toBe("Holds PETG. This profile is PLA.");
    expect(trayBlock({ type: "PLA" }, pla)).toBeNull();
  });
});

describe("range", () => {
  it("starts from the material's range, and parses what is typed", () => {
    expect(rangeText("temp-tower", "PETG")).toEqual({ start: "260", end: "230", step: "" });
    expect(rangeText("flow-yolo", "PLA")).toEqual({ start: "", end: "", step: "" });
    expect(parseRange("flow-yolo", { start: "", end: "", step: "" })).toBeNull();
    expect(parseRange("pa-pattern", { start: "0", end: "0.1", step: "0.002" })).toEqual({ start: 0, end: 0.1, step: 0.002 });
    expect(parseRange("temp-tower", { start: "230", end: "190", step: "5" })).toEqual({ start: 230, end: 190, step: null });
    expect(Number.isNaN(parseRange("pa-pattern", { start: "", end: "1", step: "0.1" })!.start)).toBe(true);
  });
  it("counts steps only for a good range", () => {
    expect(stepWords("pa-pattern", { start: 0, end: 0.1, step: 0.005 })).toBe("21 steps");
    expect(stepWords("temp-tower", { start: 230, end: 190, step: null })).toBe("9 steps");
    expect(stepWords("pa-pattern", { start: 0.1, end: 0, step: 0.005 })).toBeNull();
    expect(stepWords("input-shaping", { start: 15, end: 110, step: null })).toBeNull();
  });
  it("sends only the input's own fields", () => {
    const extra = { test: "vfa" as const, profileId: "p", colourId: null, range: null, tray: 2, extruder: null, secret: "x" };
    expect(Object.keys(calibrationInput(extra)).sort()).toEqual(["colourId", "extruder", "nozzle", "profileId", "range", "test", "tray"]);
  });
  it("sends an uploaded model only with its own test", () => {
    const model = { upload: "u1", name: "hook.stl", matrix: Array.from({ length: 16 }, (_, i) => i) };
    const base = { profileId: "p", colourId: null, range: null, tray: null, extruder: null, model };
    expect(calibrationInput({ ...base, test: "own-model" }).model).toEqual(model);
    expect(calibrationInput({ ...base, test: "own-model", model: null }).model).toBeNull();
    expect("model" in calibrationInput({ ...base, test: "print-benchy" })).toBe(false);
  });
});

describe("own model", () => {
  const placement = { upload: "u1", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 90, 80, 0, 1], trouble: null, reach: null, size: [20, 20, 30] };
  it("is ready once it is up, placed and fits", () => {
    expect(ownModelOf({ id: "u1", name: "hook.stl" }, placement)).toEqual({ upload: "u1", name: "hook.stl", matrix: placement.matrix });
    expect(ownModelOf(null, placement)).toBeNull();
    expect(ownModelOf({ id: "u2", name: "other.stl" }, placement)).toBeNull();
    expect(ownModelOf({ id: "u1", name: "hook.stl" }, { ...placement, trouble: "tall" })).toBeNull();
  });
  it("says why it can't print where it is", () => {
    expect(fitWords("tall", "P2S")).toMatch(/Too tall for the P2S/);
    expect(fitWords("off", "P2S")).toMatch(/doesn't fit/);
    expect(fitWords(null, "P2S")).toBeNull();
  });
});

describe("runs", () => {
  const values = [
    { label: "+5", value: 1.05, where: "block +5" },
    { label: "0", value: 1, where: "block 0" },
  ];
  it("offers a pick for a printed run that saves, values for one that doesn't", () => {
    expect(runAction({ status: "printed", test: "flow-yolo", values })).toBe("pick");
    expect(runAction({ status: "printed", test: "vfa", values })).toBe("reference");
    expect(runAction({ status: "printing", test: "flow-yolo", values })).toBeNull();
    expect(runAction({ status: "saved", test: "flow-yolo", values })).toBeNull();
    expect(runAction({ status: "printed", test: "bambu-auto-pa", values: [] })).toBeNull();
    expect(runAction({ status: "printed", test: "print-benchy", values: [] })).toBe("check");
    expect(runAction({ status: "printing", test: "print-benchy", values: [] })).toBeNull();
  });
  it("names the saved value", () => {
    expect(chosenWords({ chosen: 1.05, values })).toBe("+5");
    expect(chosenWords({ chosen: 0.97, values })).toBe("0.97");
    expect(chosenWords({ chosen: null, values })).toBeNull();
  });
  it("knows when to keep looking", () => {
    expect(anyLive([{ status: "saved" }, { status: "slicing" }])).toBe(true);
    expect(anyLive([{ status: "failed" }])).toBe(false);
    expect(anyLive(undefined)).toBe(false);
  });
});
