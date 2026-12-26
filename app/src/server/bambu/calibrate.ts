import { DEV_MODE_HELP, ackError, ackSucceeded } from "./ack";
import type { PrinterLink } from "./link";

/**
 * The printer's own Flow Dynamics (pressure advance) test, started over MQTT the way Bambu Studio does it for
 * the X1 series and the A1 (src/slic3r/GUI/DeviceManager.cpp `command_start_pa_calibration` with mode 0, from
 * CalibrationWizard.cpp "mode = 0 for auto"; the result is read back with `extrusion_cali_get_result`, parsed in
 * DeviceCore/DevCalib.cpp `ExtrusionCalibGetResultParse`). Newer printers (the H2 series, the P2S) do it with
 * a sliced file instead, which this app cannot build, so they are turned away before anything is sent.
 *
 * Every field is a number or a short string made here from the profile and the printer's own report. Nothing
 * a person typed ever goes into the message.
 */

export { supportsAutoPa } from "@shared/calibration";

/** The nozzle sizes the command knows; Bambu Studio sends "0" for any other, which the printer will not take. */
const SIZES = ["0.2", "0.4", "0.6", "0.8"];

export type AutoPaStart = {
  /** ams_mapping index: unit × 4 + slot, an AMS HT's own id, 254 for the outside spool. */
  tray: number;
  extruder: number;
  nozzleDiameter: string;
  nozzleTemp: number;
  bedTemp: number;
  maxVolumetricSpeed: number;
  filamentId: string;
  settingId: string;
};

/** The unit and slot a tray index stands for, as the command wants them. */
export function amsSlotOf(tray: number): { ams: number; slot: number } {
  if (tray >= 128) return { ams: tray, slot: 0 };
  return { ams: Math.floor(tray / 4), slot: tray % 4 };
}

/** "0.4" for a nozzle size the command takes, else null. */
export function nozzleSizeOf(value: string | number): string | null {
  const text = Number(value).toFixed(1);
  return SIZES.includes(text) ? text : null;
}

/** The `extrusion_cali` message's fields (the printer's own test, one filament). */
export function autoPaPayload(s: AutoPaStart) {
  const { ams, slot } = amsSlotOf(s.tray);
  return {
    nozzle_diameter: s.nozzleDiameter,
    mode: 0,
    filaments: [
      {
        tray_id: s.tray,
        extruder_id: s.extruder,
        bed_temp: Math.round(s.bedTemp),
        filament_id: s.filamentId,
        setting_id: s.settingId,
        nozzle_temp: Math.round(s.nozzleTemp),
        ams_id: ams,
        slot_id: slot,
        // "HS00-0.4": a standard-flow nozzle (H = hotend, S = standard) of that size.
        nozzle_id: `HS00-${s.nozzleDiameter}`,
        nozzle_diameter: s.nozzleDiameter,
        max_volumetric_speed: s.maxVolumetricSpeed.toFixed(6),
      },
    ],
  };
}

/** Tell the printer to run its own pressure advance test. */
export async function startAutoPa(link: PrinterLink, start: AutoPaStart) {
  if (link.state.commandsAllowed === false) throw new Error(DEV_MODE_HELP);
  const ack = await link.command("extrusion_cali", autoPaPayload(start), 15_000);
  if (ack && !ackSucceeded(ack)) throw ackError(ack, "start its own test");
}

/**
 * The K the printer found for this tray: asks for the results of this nozzle size and takes the entry for the
 * tray (the only one, when the printer does not name trays). Null when it has no result or it is out of
 * Bambu Studio's own sensible range (0 to 10).
 */
export async function readAutoPaResult(link: PrinterLink, nozzleDiameter: string, tray: number): Promise<number | null> {
  const reply = await link.ask("extrusion_cali_get_result", { nozzle_diameter: nozzleDiameter }, 15_000);
  return kValueOf(reply, tray);
}

/** The K in a reply to `extrusion_cali_get_result`, for one tray. Exported for the tests. */
export function kValueOf(reply: Record<string, unknown> | null, tray: number): number | null {
  const list = Array.isArray(reply?.filaments) ? (reply!.filaments as unknown[]) : [];
  const found = list.filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null && !Array.isArray(f));
  const mine = found.find((f) => Number(f.tray_id) === tray) ?? (found.length === 1 ? found[0] : undefined);
  if (!mine) return null;
  const k = typeof mine.k_value === "string" ? Number(mine.k_value) : mine.k_value;
  return typeof k === "number" && Number.isFinite(k) && k >= 0 && k <= 10 ? k : null;
}
