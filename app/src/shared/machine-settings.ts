/**
 * A printer's machine settings, as OrcaSlicer's and Bambu Studio's Printer
 * settings have them: the stock machine preset plus the admin's changes
 * (bed size, start and end G-code, motion limits, retraction…). Changes are
 * the printer's own, kept on the printer row (`machine_overrides`), and go
 * into every slice, arrange, orient and calibration for it, merged over the
 * machine preset of whatever nozzle size it slices for.
 *
 * Also which part moves in Z (bed or toolhead), so the jog arrows point the
 * way the thing you watch moves.
 *
 * Pure data: safe to import on the server and the page.
 */
import type { ProfileField } from "./profile-fields";
import type { Overrides } from "./profiles";

/* ---------- which part moves in Z ---------- */

/**
 * What moves when Z changes. "bed": the bed rises and falls under a fixed
 * head (Bambu X1/P1/P2/H2, Prusa Core One and XL, Voron 0 and Trident,
 * Snapmaker U1 and J1, Ender-5). "toolhead": the bed stays put in Z and the
 * head or gantry climbs (Voron 2.4, Ender-3 style bed-slingers whose bed
 * moves on Y, Bambu A1, Prusa MK and Mini).
 */
export type ZMoves = "bed" | "toolhead";
export const Z_MOVES = ["bed", "toolhead"] as const;

/** Which part moves in Z on a model, from its brand and the slicer's model name. Custom printers start as "toolhead" (a Voron 2 build) and can be changed. */
export function zMovesOf(brand: string, model: string): ZMoves {
  const b = brand.toLowerCase();
  const m = model.toLowerCase();
  if (b.includes("bambu")) return /\ba1\b|a1 mini/.test(m) ? "toolhead" : "bed";
  if (b.includes("voron")) return /voron 2|\b2\.\d/.test(m) ? "toolhead" : "bed";
  if (b.includes("prusa")) return /core ?one|\bxl\b/.test(m) ? "bed" : "toolhead";
  if (b.includes("snapmaker")) return /\bu1\b|\bj1\b/.test(m) ? "bed" : "toolhead";
  if (b.includes("creality")) return /ender[- ]?5|\bk1|\bk2/.test(m) ? "bed" : "toolhead";
  return "toolhead";
}

/**
 * The jog direction the on-screen UP arrow sends for Z. Direction +1 is always
 * Z+ (nozzle and bed further apart), as in shared/printer-controls.ts. On a
 * "toolhead" printer the head climbs: up is +1. On a "bed" printer the bed
 * rises: up is −1. Down is the opposite.
 */
export const zUpDirection = (moves: ZMoves): 1 | -1 => (moves === "toolhead" ? 1 : -1);

/* ---------- the settings ---------- */

export const MACHINE_TABS = ["Bed", "G-code", "Motion", "Extruder", "All settings"] as const;
export type MachineTab = (typeof MACHINE_TABS)[number];

/** The G-code scripts, in the order the G-code tab's switch shows them. */
export const GCODE_SCRIPTS = [
  { key: "machine_start_gcode", label: "Start" },
  { key: "machine_end_gcode", label: "End" },
  { key: "before_layer_change_gcode", label: "Before layer change" },
  { key: "layer_change_gcode", label: "After layer change" },
  { key: "machine_pause_gcode", label: "Pause" },
  { key: "change_filament_gcode", label: "Filament change" },
] as const;
export const GCODE_KEYS: ReadonlySet<string> = new Set(GCODE_SCRIPTS.map((s) => s.key));
/** A key holding G-code (the six scripts above, and the rest the slicers keep, like time_lapse_gcode): it may span lines and be up to GCODE_MAX long. */
export const isGcodeKey = (key: string) => GCODE_KEYS.has(key) || /_gcode$/.test(key);

/** Placeholders worth knowing in a start script, for the G-code tab's little list. Inserted at the cursor when clicked. */
export const GCODE_PLACEHOLDERS = [
  { text: "[nozzle_temperature_initial_layer]", label: "First-layer nozzle °C" },
  { text: "[bed_temperature_initial_layer_single]", label: "First-layer bed °C" },
  { text: "[chamber_temperature]", label: "Chamber °C" },
  { text: "{first_layer_print_min[0]},{first_layer_print_min[1]}", label: "First layer's front-left corner" },
  { text: "{first_layer_print_max[0]},{first_layer_print_max[1]}", label: "First layer's back-right corner" },
  { text: "[layer_num]", label: "Layer number" },
  { text: "[layer_z]", label: "Layer height (Z)" },
  { text: "[filament_type]", label: "Filament type" },
] as const;

/**
 * A Klipper start script that leaves all heating to PRINT_START (heat the bed,
 * home, level and mesh with a warm but not hot nozzle, then heat to print).
 * The slicer's stock Voron script heats the nozzle fully first, so it oozes
 * while probing. Offered as one click on Klipper printers.
 */
export const KLIPPER_START_GCODE =
  "PRINT_START EXTRUDER=[nozzle_temperature_initial_layer] BED=[bed_temperature_initial_layer_single] CHAMBER=[chamber_temperature] PRINT_MIN={first_layer_print_min[0]},{first_layer_print_min[1]} PRINT_MAX={first_layer_print_max[0]},{first_layer_print_max[1]}";

const MM = "mm";
const MMS = "mm/s";
const ACC = "mm/s²";

type Row = [key: string, label: string, kind?: ProfileField["kind"], unit?: string, options?: ProfileField["options"]];
const group = (tab: MachineTab, name: string, rows: Row[]): ProfileField[] =>
  rows.map(([key, label, kind = "number", unit, options]) => ({ key, label, kind, unit, options, tab, group: name }));
const opts = (...pairs: Array<[string, string]>) => pairs.map(([value, label]) => ({ value, label }));

/**
 * The curated machine fields, by tab and group. printable_area is laid out as
 * width, depth and origin (see bedFromArea); the G-code keys have their own
 * editor; every other key the stock preset sets goes under All settings.
 * Machine motion keys hold two values [normal, silent]; the fields edit both
 * at once with writeAll (shared/profile-fields.ts), as the filament editor does.
 */
export const MACHINE_FIELDS: ProfileField[] = [
  ...group("Bed", "Size", [
    ["printable_area", "Bed", "text"],
    ["printable_height", "Max print height", "number", MM],
  ]),
  ...group("Bed", "Nozzle", [["z_offset", "Z offset", "number", MM]]),
  ...GCODE_SCRIPTS.map(({ key, label }): ProfileField => ({ key, label, kind: "text", tab: "G-code", group: "Scripts" })),
  ...group("Motion", "Speed", [
    ["machine_max_speed_x", "Max speed X", "number", MMS],
    ["machine_max_speed_y", "Max speed Y", "number", MMS],
    ["machine_max_speed_z", "Max speed Z", "number", MMS],
    ["machine_max_speed_e", "Max speed E", "number", MMS],
  ]),
  ...group("Motion", "Acceleration", [
    ["machine_max_acceleration_x", "Max acceleration X", "number", ACC],
    ["machine_max_acceleration_y", "Max acceleration Y", "number", ACC],
    ["machine_max_acceleration_z", "Max acceleration Z", "number", ACC],
    ["machine_max_acceleration_e", "Max acceleration E", "number", ACC],
    ["machine_max_acceleration_extruding", "While printing", "number", ACC],
    ["machine_max_acceleration_retracting", "While retracting", "number", ACC],
    ["machine_max_acceleration_travel", "While travelling", "number", ACC],
  ]),
  ...group("Motion", "Jerk", [
    ["machine_max_jerk_x", "Max jerk X", "number", MMS],
    ["machine_max_jerk_y", "Max jerk Y", "number", MMS],
    ["machine_max_jerk_z", "Max jerk Z", "number", MMS],
    ["machine_max_jerk_e", "Max jerk E", "number", MMS],
  ]),
  ...group("Motion", "Limits", [["emit_machine_limits_to_gcode", "Write these limits into the G-code", "bool"]]),
  ...group("Extruder", "Retraction", [
    ["retraction_length", "Length", "number", MM],
    ["retraction_speed", "Speed", "number", MMS],
    ["deretraction_speed", "Push-back speed", "number", MMS],
    ["retraction_minimum_travel", "Only after a travel of", "number", MM],
    ["retract_when_changing_layer", "Retract on layer change", "bool"],
    ["wipe", "Wipe while retracting", "bool"],
    ["use_firmware_retraction", "Use the firmware's retraction (G10/G11)", "bool"],
  ]),
  ...group("Extruder", "Z-hop", [
    ["z_hop", "Height", "number", MM],
    ["z_hop_types", "Kind", "enum", undefined, opts(["Normal Lift", "Normal"], ["Slope Lift", "Slope"], ["Spiral Lift", "Spiral"], ["Auto Lift", "Auto"])],
  ]),
  ...group("Extruder", "Layer height", [
    ["min_layer_height", "Thinnest layer", "number", MM],
    ["max_layer_height", "Thickest layer", "number", MM],
  ]),
];

export const MACHINE_FIELD_KEYS: ReadonlySet<string> = new Set(MACHINE_FIELDS.map((f) => f.key));

/**
 * Keys that are never changed here: what the preset is, which nozzle and
 * hotend it is for, how the app reaches the printer, and multi-nozzle reach
 * (the H2's zones, which slicing and sending depend on). The page shows them
 * read-only under All settings; the server refuses them.
 */
const LOCKED = new Set([
  "inherits",
  "from",
  "name",
  "type",
  "version",
  "instantiation",
  "setting_id",
  "printer_settings_id",
  "printer_model",
  "printer_variant",
  "printer_technology",
  "printer_structure",
  "printer_extruder_id",
  "printer_extruder_variant",
  "master_extruder_id",
  "nozzle_diameter",
  "nozzle_type",
  "nozzle_volume",
  "nozzle_volume_type",
  "nozzle_height",
  "extruder_type",
  "extruder_variant_list",
  "physical_extruder_map",
  "extruder_printable_area",
  "extruder_printable_height",
  "default_print_profile",
  "default_filament_profile",
  "default_nozzle_volume_type",
  "upward_compatible_machine",
  "gcode_flavor",
  "host_type",
  "bbl_use_printhost",
  "support_multi_bed_types",
]);
export const isLockedMachineKey = (key: string) => LOCKED.has(key) || /^print_?host|^printhost_|^compatible_/.test(key);

/** The longest a G-code script may be, in characters. */
export const GCODE_MAX = 20_000;
/** The longest any other value may be. */
export const VALUE_MAX = 2_000;
/** The most values one key may hold (per-extruder and [normal, silent] lists). */
export const VALUES_MAX = 16;
/** The most keys one printer may change. */
export const KEYS_MAX = 300;
/** What a slicer key looks like. Anything else is refused. */
export const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;

/* ---------- the bed, as printable_area ---------- */

export type BedShape = { width: number; depth: number; /** printable_area's front-left corner. */ originX: number; originY: number };

/** printable_area ("0x0", "350x0", "350x350", "0x350") → width, depth and origin. Null for a shape that is not a rectangle of numbers. */
export function bedFromArea(area: string | string[] | undefined): BedShape | null {
  const list = Array.isArray(area) ? area : typeof area === "string" ? area.split(",") : [];
  const xy = list.map((p) => String(p).trim().split("x").map(Number));
  if (xy.length < 3 || xy.some((pt) => pt.length !== 2 || pt.some((n) => !Number.isFinite(n)))) return null;
  const xs = xy.map(([x]) => x!);
  const ys = xy.map(([, y]) => y!);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  return { width: Math.max(...xs) - x0, depth: Math.max(...ys) - y0, originX: x0, originY: y0 };
}

/** Width, depth and origin → printable_area, as the slicers write it. */
export function areaFromBed({ width, depth, originX, originY }: BedShape): string[] {
  const f = (n: number) => String(Math.round(n * 100) / 100);
  return [`${f(originX)}x${f(originY)}`, `${f(originX + width)}x${f(originY)}`, `${f(originX + width)}x${f(originY + depth)}`, `${f(originX)}x${f(originY + depth)}`];
}

/** The most a bed may measure along any side, in mm. */
export const BED_MAX = 2_000;

/* ---------- the API ---------- */

/** What the firmware itself says the axes reach (Klipper's toolhead.axis_maximum), for a hint when the slicer disagrees. */
export type FirmwareLimits = { x: number; y: number; z: number };

/** GET /api/printers/:code/machine (admins only). */
export type MachineSettingsView = {
  /** The machine preset these apply to: the one for the printer's nozzle size. */
  preset: string;
  /** Every key the stock preset sets, inheritance resolved. */
  stock: Overrides;
  /** The admin's changes: only keys whose value differs from stock. */
  overrides: Overrides;
  /** What moves in Z: the admin's choice, else the model's. */
  zMoves: ZMoves;
  /** The model's own answer, for "Reset". */
  zMovesStock: ZMoves;
  /** From the firmware, when it is a Klipper printer that is online and says. Null otherwise. */
  firmware: FirmwareLimits | null;
  /** It is a Klipper printer (Moonraker link), so the page offers the PRINT_START script. */
  klipper: boolean;
};

/**
 * PUT /api/printers/:code/machine (admins only). The whole set of changes
 * replaces the old one; an empty object goes back to stock. `zMoves` null
 * goes back to the model's answer. Answers the new MachineSettingsView.
 */
export type MachineSettingsInput = { overrides: Overrides; zMoves: ZMoves | null };
