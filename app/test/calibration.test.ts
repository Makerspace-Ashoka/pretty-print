/**
 * Calibration prints, the parts that need no database or printer: following a print's reports, the printer's
 * own test's message, and how a picked value is written down.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { autoPaPayload, kValueOf, nozzleSizeOf, supportsAutoPa } from "@server/bambu/calibrate";

let calibration: typeof import("@server/calibration");

beforeAll(async () => {
  process.env.DATABASE_URL ??= "postgresql://nobody:nobody@127.0.0.1:1/none";
  calibration = await import("@server/calibration");
});

const NAME = "Calibration · Flow rate, coarse";

describe("following a calibration print", () => {
  it("starts it when the printer runs its job, and ignores another job", () => {
    const w = { taskName: NAME, seen: false };
    expect(calibration.stepOf(w, { gcodeState: "RUNNING", subtask: NAME })).toBe("printing");
    expect(calibration.stepOf(w, { gcodeState: "RUNNING", subtask: "P-ABCDE" })).toBeNull();
  });

  it("does not believe a finished report from the print before until it was seen running", () => {
    expect(calibration.stepOf({ taskName: NAME, seen: false }, { gcodeState: "FINISH", subtask: NAME })).toBeNull();
    expect(calibration.stepOf({ taskName: NAME, seen: true }, { gcodeState: "FINISH", subtask: NAME })).toBe("printed");
    expect(calibration.stepOf({ taskName: NAME, seen: true }, { gcodeState: "FAILED", subtask: NAME })).toBe("failed");
  });

  it("fails a print the printer went idle in the middle of, but ends the printer's own test", () => {
    expect(calibration.stepOf({ taskName: NAME, seen: true }, { gcodeState: "IDLE", subtask: null })).toBe("failed");
    expect(calibration.stepOf({ taskName: null, seen: true }, { gcodeState: "IDLE", subtask: null })).toBe("printed");
  });

  it("names the job after the test", () => {
    expect(calibration.taskNameOf("flow-coarse")).toBe(NAME);
  });
});

describe("writing a value down", () => {
  it("uses the test's digits and drops trailing zeros", () => {
    expect(calibration.formatValue("pa-tower", 0.04)).toBe("0.04");
    expect(calibration.formatValue("pa-tower", 0.0123456)).toBe("0.012");
    expect(calibration.formatValue("temp-tower", 215)).toBe("215");
    expect(calibration.formatValue("flow-coarse", 0.98)).toBe("0.98");
    expect(calibration.formatValue("bambu-auto-pa", 0.02)).toBe("0.02");
  });
});

describe("the printer's own test", () => {
  it("is for the X1 series and the A1 only", () => {
    for (const m of ["Bambu Lab X1 Carbon", "Bambu Lab X1E", "Bambu Lab A1", "Bambu Lab A1 mini"]) expect(supportsAutoPa(m), m).toBe(true);
    for (const m of ["Bambu Lab H2C", "Bambu Lab P2S", "Bambu Lab P1S", "Voron 2.4"]) expect(supportsAutoPa(m), m).toBe(false);
  });

  it("takes only the nozzle sizes the command knows", () => {
    expect(nozzleSizeOf("0.4")).toBe("0.4");
    expect(nozzleSizeOf("0.60")).toBe("0.6");
    expect(nozzleSizeOf("1.0")).toBeNull();
  });

  it("builds its message from numbers and ids only", () => {
    const p = autoPaPayload({ tray: 5, extruder: 0, nozzleDiameter: "0.4", nozzleTemp: 215.4, bedTemp: 55, maxVolumetricSpeed: 12, filamentId: "GFA00", settingId: "GFSA00" });
    expect(p).toMatchObject({ nozzle_diameter: "0.4", mode: 0 });
    expect(p.filaments[0]).toMatchObject({ tray_id: 5, ams_id: 1, slot_id: 1, nozzle_temp: 215, bed_temp: 55, nozzle_id: "HS00-0.4", max_volumetric_speed: "12.000000", filament_id: "GFA00" });
  });

  it("reads the K for the tray, and refuses nonsense", () => {
    expect(kValueOf({ filaments: [{ tray_id: 1, k_value: "0.020000" }, { tray_id: 2, k_value: 0.05 }] }, 2)).toBe(0.05);
    expect(kValueOf({ filaments: [{ tray_id: 1, k_value: "0.02" }] }, 3)).toBe(0.02);
    expect(kValueOf({ filaments: [{ tray_id: 1, k_value: "99" }] }, 1)).toBeNull();
    expect(kValueOf({ filaments: [{ tray_id: 1, k_value: "x" }] }, 1)).toBeNull();
    expect(kValueOf(null, 1)).toBeNull();
    expect(kValueOf({}, 1)).toBeNull();
  });
});
