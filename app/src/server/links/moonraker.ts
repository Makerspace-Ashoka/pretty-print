import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { TEMP_EVERY_MS, type TempSample } from "@shared/printer-temps";

import type {
  NozzleReading,
  PrinterState,
  ToolheadReading,
} from "@shared/printer-state";

import type { TuneInput } from "@shared/printer-controls";
import { klipperObjects, type PrintObject } from "@shared/print-objects";

import { PrettyScreen, type ScreenReport, type ScreenStatus } from "./pretty-screen";
import type { Link } from "./types";
import { blankState, jobName } from "./types";
import { bodyWithProgress, throttledProgress, uploadTimeoutMs } from "./upload-body";
import { knownFamily } from "@shared/tray-match";

/**
 * A Klipper printer through Moonraker: a websocket (JSON-RPC) for what it is
 * doing, and plain HTTP for sending files and commands.
 */

export type MoonrakerConfig = {
  host: string;
  port?: number | null;
  apiKey?: string | null;
  /** The printer model, e.g. "Snapmaker U1": the U1 has a stock snapshot camera. */ model?:
    string | null;
  /** Pretty Screen's access code, when one is saved: a second connection (MQTT) for the loaded filament, fan and speed. */
  accessCode?: string | null;
};

/** What a toolhead can be told to do (a toolchanger, like the Snapmaker U1). */
export type ToolheadAction =
  | { kind: "pick" }
  | { kind: "park" }
  | { kind: "temp"; celsius: number }
  | { kind: "load" }
  | { kind: "unload" };

/** The Klipper extruder object for a toolhead index: 0 is "extruder", N is "extruderN". */
export const extruderName = (index: number) =>
  index === 0 ? "extruder" : `extruder${index}`;

/**
 * The G-code lines for one toolhead action on a Snapmaker U1 (from its Klipper
 * source and macros). Pick and park are PICK_/PARK_ plus the upper-cased
 * extruder name; load and unload are AUTO_FEEDING in two stages.
 */
export function toolheadGcode(index: number, action: ToolheadAction): string[] {
  if (!Number.isInteger(index) || index < 0)
    throw new Error("That toolhead does not exist.");
  const name = extruderName(index).toUpperCase();
  switch (action.kind) {
    case "pick":
      return [`PICK_${name}`];
    case "park":
      return [`PARK_${name}`];
    case "temp":
      return [`M104 S${Math.round(action.celsius)} T${index}`];
    case "load":
      return [
        `AUTO_FEEDING EXTRUDER=${index} LOAD=1 STAGE=prepare`,
        `AUTO_FEEDING EXTRUDER=${index} LOAD=1 STAGE=doing`,
      ];
    case "unload":
      return [
        `AUTO_FEEDING EXTRUDER=${index} UNLOAD=1 STAGE=prepare`,
        `AUTO_FEEDING EXTRUDER=${index} UNLOAD=1 STAGE=doing`,
      ];
  }
}

type Json = Record<string, any>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function merge(target: Json, patch: Json) {
  for (const [key, value] of Object.entries(patch)) {
    if (isObject(value) && isObject(target[key])) merge(target[key], value);
    else target[key] = value;
  }
}

const GCODE_STATE: Record<string, string> = {
  standby: "IDLE",
  printing: "RUNNING",
  paused: "PAUSE",
  complete: "FINISH",
  cancelled: "FAILED",
  error: "FAILED",
};

/** "#RRGGBB" from a hex string ("ff6a13", "#FF6A13FF") or a colour number. */
function colourOf(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw))
    return `#${(raw & 0xffffff).toString(16).padStart(6, "0").toUpperCase()}`;
  if (typeof raw === "string") {
    const hex = raw.replace(/^#|^0x/i, "");
    if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex))
      return `#${hex.slice(0, 6).toUpperCase()}`;
  }
  return null;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** The extruder objects present, as indexes: "extruder" is 0, "extruder1" is 1. */
function extruderIndexes(status: Json) {
  const out: number[] = [];
  for (const key of Object.keys(status)) {
    const m = /^extruder(\d*)$/.exec(key);
    if (m) out.push(m[1] ? Number(m[1]) : 0);
  }
  return out.sort((a, b) => a - b);
}

/**
 * The material and its sub-type together: "PLA" + "SnapSpeed" is "PLA SnapSpeed",
 * "PLA" + "Silk" is "PLA Silk". The sub-type alone ("SnapSpeed") names no
 * material, so the app could not tell the spool is PLA. A sub-type that is a
 * material itself ("PLA" + "PLA-CF") stands alone.
 */
export function withSubType(type: string | null, sub: string | null): string | null {
  if (!type) return null;
  if (!sub || sub.toUpperCase() === type.toUpperCase()) return type;
  if (knownFamily(sub)) return sub;
  return `${type} ${sub}`;
}

/** "#RRGGBB" from a Snapmaker "RRGGBBAA" string. */
const rgbaColour = (v: unknown) => colourOf(typeof v === "string" ? v : null);

/**
 * What is loaded in toolhead `index` of a Snapmaker U1: its print_task_config
 * (the filament the printer is set to use), then the RFID reader's
 * filament_detect.info, then a guess from any other filament-ish object.
 */
function filamentOf(status: Json, index: number): ToolheadReading["filament"] {
  const cfg = isObject(status.print_task_config)
    ? status.print_task_config
    : null;
  if (cfg && Array.isArray(cfg.filament_exist)) {
    if (
      cfg.filament_exist[index] === true ||
      cfg.filament_exist[index] === undefined
    ) {
      const type = str(cfg.filament_type?.[index]);
      const sub = str(cfg.filament_sub_type?.[index]);
      const vendor = str(cfg.filament_vendor?.[index]);
      const colour = rgbaColour(cfg.filament_color_rgba?.[index]);
      if (type || colour)
        return {
          type: withSubType(type, sub),
          colour,
          name: vendor,
        };
    }
    return null;
  }
  const detect =
    isObject(status.filament_detect) &&
    Array.isArray(status.filament_detect.info)
      ? status.filament_detect.info[index]
      : null;
  if (isObject(detect)) {
    const vendor = str(detect.VENDOR);
    const type = str(detect.MAIN_TYPE);
    if (vendor && vendor !== "NONE" && type && type !== "NONE")
      return { type, colour: colourOf(detect.RGB_1), name: vendor };
  }
  return filamentFor(status, index);
}

/** Is filament sitting in toolhead `index`: its feed channel first, then its motion sensor. */
function loadedOf(status: Json, index: number): boolean | null {
  const feed = feedOf(status, index);
  if (feed && typeof feed.filament_detected === "boolean")
    return feed.filament_detected;
  const sensor = status[`filament_motion_sensor e${index}_filament`];
  if (isObject(sensor) && typeof sensor.filament_detected === "boolean")
    return sensor.filament_detected;
  return null;
}

/** The feed channel entry for toolhead `index` (filament_feed left holds 0 and 1, right holds 2 and 3). */
function feedOf(status: Json, index: number): Json | null {
  for (const side of ["left", "right"]) {
    const group = status[`filament_feed ${side}`];
    const entry = isObject(group) ? group[`extruder${index}`] : null;
    if (isObject(entry)) return entry;
  }
  return null;
}

/**
 * Last resort guess: Klipper has no standard object
 * for loaded filament, so we look through any object whose name mentions
 * filament, tool, rfid or mmu, for fields like filament_type, color/colour
 * and vendor/name, and match each to a tool by the number in its name (or by
 * its position in a list). The real U1 may name these differently.
 */
function filamentFor(status: Json, index: number): ToolheadReading["filament"] {
  const read = (o: Json) => {
    const type = str(o.filament_type) ?? str(o.type) ?? str(o.material);
    const colour = colourOf(
      o.color ?? o.colour ?? o.filament_color ?? o.filament_colour,
    );
    const name =
      str(o.vendor) ?? str(o.name) ?? str(o.filament_name) ?? str(o.sub_type);
    return type || colour || name ? { type, colour, name } : null;
  };
  for (const [key, value] of Object.entries(status)) {
    if (
      !/filament|tool|rfid|mmu/i.test(key) ||
      !isObject(value) ||
      /^(toolhead)$/i.test(key)
    )
      continue;
    const m = /(\d+)\s*$/.exec(key);
    if (m && Number(m[1]) === index) {
      const direct = read(value);
      if (direct) return direct;
    }
    // One object holding every tool, as a list or as "0"/"tool0" keys.
    for (const list of [
      value.channels,
      value.tools,
      value.filaments,
      value.slots,
    ]) {
      if (Array.isArray(list) && isObject(list[index])) {
        const f = read(list[index]);
        if (f) return f;
      }
    }
    for (const k of [String(index), `tool${index}`, `extruder${index}`]) {
      if (isObject(value[k])) {
        const f = read(value[k]);
        if (f) return f;
      }
    }
  }
  return null;
}

/** Turns Moonraker's merged object status into the state the rest of the app understands. */
export function moonrakerState(
  status: Json,
  prev?: PrinterState,
): PrinterState {
  const base = prev ?? blankState();
  const ps = isObject(status.print_stats) ? status.print_stats : {};
  const sd = isObject(status.virtual_sdcard) ? status.virtual_sdcard : {};
  const ds = isObject(status.display_status) ? status.display_status : {};
  const bed = isObject(status.heater_bed) ? status.heater_bed : {};
  const th = isObject(status.toolhead) ? status.toolhead : {};
  const wh = isObject(status.webhooks) ? status.webhooks : {};

  let gcodeState: string | null =
    GCODE_STATE[String(ps.state)] ?? base.gcodeState;
  let error: string | null = null;
  const printing = ps.state === "printing" || ps.state === "paused";
  if (
    !printing &&
    ps.state !== "complete" &&
    ps.state !== "cancelled" &&
    ps.state !== "error"
  ) {
    if (wh.state === "startup") gcodeState = "PREPARE";
  }
  if (wh.state === "shutdown" || wh.state === "error") {
    gcodeState = "FAILED";
    error =
      str(wh.state_message) ??
      "The printer firmware has shut down. Restart it from Mainsail or Fluidd.";
  } else if (ps.state === "error") {
    error = str(ps.message) ?? "The printer reported an error.";
  }

  const progress = num(ds.progress) ?? num(sd.progress);
  const duration = num(ps.print_duration);
  const info = isObject(ps.info) ? ps.info : {};

  const indexes = extruderIndexes(status);
  const nozzles: NozzleReading[] = indexes.map((id) => {
    const e = status[id === 0 ? "extruder" : `extruder${id}`] as Json;
    return { id, temp: num(e.temperature) ?? 0, target: num(e.target) ?? 0 };
  });
  const activeName = str(th.extruder) ?? "extruder";
  const activeIndex = Number(/^extruder(\d*)$/.exec(activeName)?.[1] || 0);
  const active = isObject(status[activeName])
    ? (status[activeName] as Json)
    : null;

  const axes = str(th.homed_axes);
  // toolhead.axis_maximum: [x, y, z, e], what the firmware itself lets the axes reach.
  const axisMax = Array.isArray(th.axis_maximum) ? th.axis_maximum.map((n) => (typeof n === "number" && Number.isFinite(n) ? n : null)) : [];
  const out: PrinterState = {
    ...base,
    ...(axisMax[0] != null && axisMax[1] != null && axisMax[2] != null ? { axisMax: { x: axisMax[0], y: axisMax[1], z: axisMax[2] } } : {}),
    gcodeState,
    firmwareDown: wh.state === "shutdown" || wh.state === "error",
    error,
    percent: progress === null ? null : Math.round(100 * progress),
    remainingMinutes:
      duration !== null && progress !== null && progress >= 0.01
        ? Math.round((duration / progress - duration) / 60)
        : null,
    layer: num(info.current_layer),
    totalLayers: num(info.total_layer),
    subtask: jobName(ps.filename),
    nozzleTemp: num(active?.temperature),
    nozzleTarget: num(active?.target),
    bedTemp: num(bed.temperature),
    bedTarget: num(bed.target),
    nozzles,
    activeNozzle: active ? activeIndex : null,
    homed:
      axes === null
        ? null
        : {
            x: axes.includes("x"),
            y: axes.includes("y"),
            z: axes.includes("z"),
          },
    trays: [],
    commandsAllowed: true,
  };
  if (indexes.length > 1) {
    out.toolheads = indexes.map((index) => {
      const n = nozzles.find((x) => x.id === index)!;
      const e = status[extruderName(index)] as Json;
      const state = str(e.state);
      const feed = feedOf(status, index);
      return {
        index,
        temp: n.temp,
        target: n.target,
        active:
          index === activeIndex && active !== null && str(th.extruder) !== null,
        filament: filamentOf(status, index),
        parked: state === null ? null : state === "PARKED",
        state,
        loaded: loadedOf(status, index),
        feed: str(feed?.channel_state),
        nozzle: num(e.nozzle_diameter),
      };
    });
  } else delete out.toolheads;
  return out;
}

/** Names a chamber, case or lamp light might go by in a Klipper config. */
const LIGHT_NAME = /cavity|chamber|case|enclosure|light|lamp/i;

/** How a printer's light is switched and read, found from what its Klipper has (see findLight). */
export type LightKind =
  /** Moonraker's wled strip "chamber"; on is a macro, off is Moonraker's own call. */
  | { kind: "wled"; idle: string; printing: string | null }
  /** A Klipper led, neopixel or dotstar: SET_LED. */
  | { kind: "led"; name: string; object: string }
  /** An output pin: SET_PIN. */
  | { kind: "pin"; name: string; object: string }
  /** The nozzle lights, with macros (a Voron with a Stealthburner): the neopixels in its chain say whether they are on. */
  | { kind: "nozzle"; on: string; off: string; pixels: string[] };

/** The first light a printer has to switch, from the object names Klipper lists; null when none. `hasChamberStrip` says whether Moonraker has a wled strip "chamber". */
export function findLight(names: readonly string[], hasChamberStrip: boolean): LightKind | null {
  const macros = new Map<string, string>();
  for (const n of names) {
    const m = /^gcode_macro (.+)$/i.exec(n);
    if (m) macros.set(m[1]!.toLowerCase(), m[1]!);
  }
  const idle = macros.get("idle_chamber_light");
  if (hasChamberStrip && idle) return { kind: "wled", idle, printing: macros.get("printing_chamber_light") ?? null };
  for (const n of names) {
    const m = /^(led|neopixel|dotstar) (.+)$/i.exec(n);
    if (m && LIGHT_NAME.test(m[2]!)) return { kind: "led", name: m[2]!, object: n };
  }
  for (const n of names) {
    const m = /^output_pin (.+)$/i.exec(n);
    if (m && LIGHT_NAME.test(m[1]!)) return { kind: "pin", name: m[1]!, object: n };
  }
  const on = macros.get("set_nozzle_leds_on");
  const off = macros.get("set_nozzle_leds_off");
  if (on && off) return { kind: "nozzle", on, off, pixels: names.filter((n) => /^neopixel /i.test(n)) };
  return null;
}

/** Is any of a Klipper led's chips lit? Colour data is a list of [red, green, blue, white?] per chip, each 0 to 1. Null when it is not that. */
export function ledOn(colourData: unknown, whiteOnly = false): boolean | null {
  if (!Array.isArray(colourData) || colourData.length === 0) return null;
  const chips = colourData.filter(Array.isArray) as unknown[][];
  if (chips.length === 0) return null;
  // The nozzle chain holds rainbow LEDs without a white one: only the white channel says the light is on.
  return chips.some((chip) => (whiteOnly ? typeof chip[3] === "number" && chip[3] > 0.5 : chip.some((v) => typeof v === "number" && v > 0)));
}

const level = (v: boolean) => (v ? 1 : 0);

export class MoonrakerLink implements Link {
  readonly kind = "moonraker" as const;
  state: PrinterState = blankState();

  private listeners = new Set<(s: PrinterState) => void>();
  private status: Json = {};
  private socket: WebSocket | null = null;
  private stopped = true;
  private retry = 2000;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private port: number | null;
  private nextId = 1;
  private pending = new Map<number, (r: any) => void>();
  /** Pretty Screen, when its code is saved. It never decides `connection` or `error`. */
  private screen: PrettyScreen | null = null;
  private screenStatus: ScreenStatus = "connecting";
  private screenReport: ScreenReport | null = null;
  private lightKind: LightKind | null = null;
  /** What the switch says now: undefined until it has been read once, null when it cannot be told. */
  private lightNow: boolean | null | undefined = undefined;
  private lightTimer: ReturnType<typeof setInterval> | null = null;
  private lightSoon: ReturnType<typeof setTimeout> | null = null;
  /** The light and its way of switching are looked for once per connection to Moonraker. */
  private lightLooked = false;

  constructor(private config: MoonrakerConfig) {
    this.port = config.port ?? null;
    if (config.accessCode) {
      this.screen = new PrettyScreen(
        { host: config.host, accessCode: config.accessCode },
        {
          update: (status, report) => {
            this.screenStatus = status;
            this.screenReport = report;
            this.replace(this.view(this.state));
          },
        },
      );
      this.state = this.view(this.state);
    }
  }

  /** The state with what comes from beside Moonraker laid over it: Pretty Screen's spool, fan and speed, and the light. */
  private view(state: PrinterState): PrinterState {
    const out: PrinterState = { ...state };
    const report = this.screenStatus === "online" ? this.screenReport : null;
    if (this.screen) {
      out.screen = { status: this.screenStatus };
      if (report) {
        out.fan = report.fan;
        out.speedMode = report.speedMode;
      } else {
        delete out.fan;
        delete out.speedMode;
      }
      // A toolchanger keeps its own toolheads' filament; this is for a printer with one spool.
      if (!out.toolheads?.length) {
        const f = report?.filament ?? null;
        out.trays = report
          ? [{ index: 254, unit: -1, slot: 0, extruder: 0, type: f?.type ?? null, colour: f?.colour ?? null, name: f ? [f.brand, f.colourName].filter(Boolean).join(" ") || null : null, colourName: f?.colourName ?? null, infoIdx: null, remain: null }]
          : [];
        out.trayNow = f && (out.gcodeState === "RUNNING" || out.gcodeState === "PAUSE") ? 254 : null;
      }
    }
    // The light: Pretty Screen's when it reports one (Moonraker's wled only echoes what was last sent); else Moonraker's way of switching one.
    const screenLight = report ? report.light : undefined;
    const light = screenLight !== undefined ? screenLight : this.lightKind ? (this.lightNow ?? null) : undefined;
    if (light === undefined) delete out.light;
    else out.light = light;
    return out;
  }

  private replace(state: PrinterState) {
    this.state = state;
    for (const l of this.listeners) l(this.state);
  }

  private get base() {
    return `http://${this.config.host}:${this.port ?? 7125}`;
  }

  private headers(extra: Record<string, string> = {}) {
    return this.config.apiKey
      ? { "X-Api-Key": this.config.apiKey, ...extra }
      : extra;
  }

  onChange(listener: (s: PrinterState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<PrinterState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.state);
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.screen?.start();
    void this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.stopLight();
    this.screen?.stop();
    this.socket?.close();
    this.socket = null;
  }

  /** Read everything again now: subscribing answers with the full status. Reconnects at once if down. */
  sync() {
    if (this.stopped) return this.start();
    if (this.socket?.readyState === 1) {
      void this.subscribe();
      return;
    }
    // Still opening, or already trying: it reads everything once it is in.
    if (this.socket || this.state.connection === "connecting") return;
    if (this.timer) clearTimeout(this.timer);
    this.retry = 2000;
    void this.connect();
  }

  private again() {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.connect(), this.retry);
    this.retry = Math.min(this.retry * 2, 30000);
  }

  /** Finds the port: the one given, else 7125, else 80 (behind Mainsail/Fluidd's nginx). */
  private async reach(): Promise<
    { ok: true } | { ok: false; authError: boolean }
  > {
    const tryPort = async (port: number) => {
      try {
        const res = await fetch(
          `http://${this.config.host}:${port}/server/info`,
          { headers: this.headers(), signal: AbortSignal.timeout(4000) },
        );
        return res;
      } catch {
        return null;
      }
    };
    const candidates = this.config.port
      ? [this.config.port]
      : this.port
        ? [this.port]
        : [7125, 80];
    for (const port of candidates) {
      const res = await tryPort(port);
      if (!res) continue;
      if (res.status === 401 || res.status === 403)
        return { ok: false, authError: true };
      if (res.ok) {
        this.port = port;
        return { ok: true };
      }
    }
    return { ok: false, authError: false };
  }

  private async connect() {
    if (this.stopped) return;
    this.set({ connection: "connecting" });
    const reached = await this.reach();
    if (this.stopped) return;
    if (!reached.ok) {
      if (reached.authError)
        this.set({
          connection: "error",
          error:
            "The printer did not accept the API key. Check it in Moonraker's settings.",
        });
      else this.set({ connection: "offline", error: null });
      return this.again();
    }
    try {
      let query = "";
      if (this.config.apiKey) {
        const res = await fetch(`${this.base}/access/oneshot_token`, {
          headers: this.headers(),
          signal: AbortSignal.timeout(4000),
        });
        if (res.status === 401 || res.status === 403) {
          this.set({
            connection: "error",
            error:
              "The printer did not accept the API key. Check it in Moonraker's settings.",
          });
          return this.again();
        }
        const body = (await res.json()) as { result?: string };
        if (body.result) query = `?token=${encodeURIComponent(body.result)}`;
      }
      this.open(
        `ws://${this.config.host}:${this.port ?? 7125}/websocket${query}`,
      );
    } catch {
      this.set({ connection: "offline", error: null });
      this.again();
    }
  }

  private rpc(method: string, params?: Json, timeoutMs = 10000): Promise<any> {
    return new Promise((resolve, reject) => {
      const ws = this.socket;
      if (!ws || ws.readyState !== 1)
        return reject(new Error("The printer is not connected."));
      const id = this.nextId++;
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("The printer did not answer."));
      }, timeoutMs);
      this.pending.set(id, (msg) => {
        clearTimeout(t);
        if (msg.error)
          reject(new Error(msg.error.message ?? "The printer refused."));
        else resolve(msg.result);
      });
      ws.send(JSON.stringify({ jsonrpc: "2.0", method, params, id }));
    });
  }

  private open(url: string) {
    const ws = new WebSocket(url);
    this.socket = ws;
    ws.addEventListener("open", () => void this.subscribe());
    ws.addEventListener("message", (event) => {
      let msg: Json;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const done = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        return done(msg);
      }
      if (msg.method === "notify_status_update" && isObject(msg.params?.[0]))
        this.apply(msg.params[0]);
      // After an emergency stop Klipper shuts down; a firmware restart drops every subscription, so ask again once it is ready.
      else if (msg.method === "notify_klippy_shutdown")
        this.apply({ webhooks: { state: "shutdown", state_message: "Emergency stop: the firmware is shut down. Restart it to carry on." } });
      else if (msg.method === "notify_klippy_disconnected")
        this.apply({ webhooks: { state: "startup" } });
      else if (msg.method === "notify_klippy_ready") void this.subscribe();
    });
    ws.addEventListener("close", () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.stopLight();
      if (this.stopped) return;
      this.status = {};
      if (this.state.connection !== "error")
        this.set({ connection: "offline" });
      this.again();
    });
    ws.addEventListener("error", () => {
      /* "close" follows and handles it */
    });
  }

  private async subscribe() {
    try {
      const list = await this.rpc("printer.objects.list");
      const names: string[] = list?.objects ?? [];
      const wanted = names.filter(
        (n) =>
          [
            "print_stats",
            "virtual_sdcard",
            "display_status",
            "heater_bed",
            "toolhead",
            "webhooks",
            "extruder",
            "exclude_object",
          ].includes(n) ||
          /^extruder\d+$/.test(n) ||
          /filament|tool|rfid|mmu/i.test(n) ||
          n === "print_task_config",
      );
      const sub = await this.rpc("printer.objects.subscribe", {
        objects: Object.fromEntries(wanted.map((n) => [n, null])),
      });
      this.retry = 2000;
      this.status = {};
      this.apply(sub?.status ?? {});
      void this.startLight(names);
    } catch {
      // Klipper may still be starting; the socket's close or the next report will sort it out.
      this.socket?.close();
    }
  }

  private apply(patch: Json) {
    merge(this.status, patch);
    this.replace(this.view({ ...this.state, ...moonrakerState(this.status, this.state), connection: "online", lastReportAt: Date.now() }));
  }

  /* ---------- the light ---------- */

  private stopLight() {
    if (this.lightTimer) clearInterval(this.lightTimer);
    if (this.lightSoon) clearTimeout(this.lightSoon);
    this.lightTimer = this.lightSoon = null;
    this.lightLooked = false;
  }

  /** Find the light once Klipper's objects are known, then read it every few seconds: Moonraker does not push wled's state and rainbow LEDs change all the time. */
  private async startLight(names: string[]) {
    if (this.lightLooked) return;
    this.lightLooked = true;
    let strip = false;
    try {
      strip = Boolean((await this.rpc("machine.wled.strips"))?.strips?.chamber);
    } catch {
      /* no wled in this Moonraker */
    }
    if (this.stopped || this.socket?.readyState !== 1) return;
    this.lightKind = findLight(names, strip);
    if (!this.lightKind) {
      this.lightNow = undefined;
      this.replace(this.view(this.state));
      return;
    }
    await this.refreshLight();
    if (this.stopped || !this.lightLooked) return;
    this.lightTimer = setInterval(() => void this.refreshLight(), 4000);
  }

  private async queryObjects(objects: string[]): Promise<Json> {
    const res = await this.rpc("printer.objects.query", { objects: Object.fromEntries(objects.map((o) => [o, null])) });
    return isObject(res?.status) ? res.status : {};
  }

  /** What the light is now, or null when it cannot be told. */
  private async readLight(kind: LightKind): Promise<boolean | null> {
    switch (kind.kind) {
      case "wled": {
        const status = (await this.rpc("machine.wled.strips"))?.strips?.chamber?.status;
        return status === "on" ? true : status === "off" ? false : null;
      }
      case "led": {
        const o = (await this.queryObjects([kind.object]))[kind.object];
        return isObject(o) ? ledOn(o.color_data) : null;
      }
      case "pin": {
        const o = (await this.queryObjects([kind.object]))[kind.object];
        return isObject(o) && typeof o.value === "number" ? o.value > 0 : null;
      }
      case "nozzle": {
        if (kind.pixels.length === 0) return null;
        const q = await this.queryObjects(kind.pixels);
        const seen = kind.pixels.map((n) => (isObject(q[n]) ? ledOn(q[n].color_data, true) : null)).filter((v): v is boolean => v !== null);
        return seen.length === 0 ? null : seen.some(Boolean);
      }
    }
  }

  /** Read the light and tell everyone only when it changed. */
  private async refreshLight() {
    const kind = this.lightKind;
    if (!kind || this.stopped || this.socket?.readyState !== 1) return;
    let now: boolean | null;
    try {
      now = await this.readLight(kind);
    } catch {
      return;
    }
    if (this.lightKind !== kind || now === this.lightNow) return;
    this.lightNow = now;
    this.replace(this.view(this.state));
  }

  async setLight(on: boolean) {
    // Pretty Screen's light first, when its report has one (even null: its controller does not answer, and its refusal says so).
    if (this.screen && this.screenStatus === "online" && this.screenReport?.light !== undefined) {
      await this.screen.request("set_light", { on });
      return;
    }
    const kind = this.lightKind;
    if (!kind) throw new Error("This printer has no light to switch from here.");
    const printing = this.state.gcodeState === "RUNNING" || this.state.gcodeState === "PAUSE";
    switch (kind.kind) {
      case "wled":
        if (on) await this.gcode([printing && kind.printing ? kind.printing : kind.idle]);
        else
          try {
            await this.rpc("machine.wled.off", { chamber: "" }, 15000);
          } catch (error) {
            // Moonraker turns it off, then fails reading the brightness back: it did go off.
            if (!/brightness/i.test((error as Error).message)) throw error;
          }
        break;
      case "led":
        await this.gcode([`SET_LED LED=${kind.name} RED=${level(on)} GREEN=${level(on)} BLUE=${level(on)} WHITE=${level(on)}`]);
        break;
      case "pin":
        await this.gcode([`SET_PIN PIN=${kind.name} VALUE=${level(on)}`]);
        break;
      case "nozzle":
        await this.gcode([on ? kind.on : kind.off]);
        break;
    }
    // Read it at once, and again once the printer has settled.
    await this.refreshLight();
    if (this.lightSoon) clearTimeout(this.lightSoon);
    this.lightSoon = setTimeout(() => void this.refreshLight(), 1500);
  }

  /** The part fan or the speed mode, through Pretty Screen. */
  async tune(input: TuneInput) {
    if (!this.screen) throw new Error("Pretty Screen is not set up for this printer.");
    if ("fan" in input) await this.screen.request("set_fan", { percent: input.fan });
    else await this.screen.request("set_speed", { mode: input.speed });
  }

  /** A small file from the printer (a thumbnail), for the print history; null on any trouble or past `bytes`. */
  async getBytes(path: string, bytes: number): Promise<Uint8Array | null> {
    try {
      const res = await fetch(`${this.base}${path}`, { headers: this.headers(), signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      const data = new Uint8Array(await res.arrayBuffer());
      return data.length > 0 && data.length <= bytes ? data : null;
    } catch {
      return null;
    }
  }

  /** A quick read for the print history; null on any trouble. */
  async getJson(path: string): Promise<unknown | null> {
    try {
      const res = await fetch(`${this.base}${path}`, { headers: this.headers(), signal: AbortSignal.timeout(4000) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  private async http(path: string, init: RequestInit & { timeoutMs?: number } = {}) {
    let res: Response;
    try {
      const { timeoutMs, ...rest } = init;
      res = await fetch(`${this.base}${path}`, {
        ...rest,
        headers: this.headers((init.headers as Record<string, string>) ?? {}),
        signal: AbortSignal.timeout(timeoutMs ?? 60000),
        ...(rest.body instanceof ReadableStream ? { duplex: "half" } : {}),
      } as RequestInit);
    } catch {
      throw new Error(
        "The printer could not be reached. Check that it is on and on the network.",
      );
    }
    if (res.status === 401 || res.status === 403)
      throw new Error("The printer did not accept the API key.");
    if (!res.ok) {
      let detail = "";
      try {
        detail = ((await res.json()) as any)?.error?.message ?? "";
      } catch {
        /* no body */
      }
      throw new Error(
        `The printer refused (${res.status})${detail ? `: ${detail}` : "."}`,
      );
    }
    return res;
  }

  async printFile(localPath: string, remoteName: string) {
    const name = /\.[a-z0-9]+$/i.test(remoteName)
      ? remoteName
      : `${remoteName}.gcode`;
    // The form written out by hand, so it can go in pieces and say how far it has got.
    const boundary = `----pretty-print-${randomUUID()}`;
    const field = (key: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`;
    const head = Buffer.from(
      `${field("root", "gcodes")}${field("print", "true")}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name.replace(/["\r\n]/g, "_")}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const data = readFileSync(localPath);
    const progress = throttledProgress((fraction) => this.set({ upload: { name, fraction } }));
    progress(0);
    const { body, length } = bodyWithProgress([head, data, tail], progress);
    try {
      await this.http("/server/files/upload", {
        method: "POST",
        headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, "Content-Length": String(length) },
        body,
        timeoutMs: uploadTimeoutMs(length),
      });
    } finally {
      this.set({ upload: null });
    }
  }

  /** Every file in the printer's config folder, for the config backups. */
  async listConfig(): Promise<Array<{ path: string; modified: number; size: number; permissions: string }>> {
    const res = await this.http("/server/files/list?root=config");
    const body = (await res.json()) as { result?: unknown };
    const rows = Array.isArray(body.result) ? body.result : [];
    return rows
      .filter((r): r is Json => isObject(r) && typeof r.path === "string")
      .map((r) => ({ path: r.path as string, modified: num(r.modified) ?? 0, size: num(r.size) ?? 0, permissions: typeof r.permissions === "string" ? r.permissions : "rw" }));
  }

  /** One file from the config folder ("macros/park.cfg"). */
  async readConfigFile(path: string): Promise<Uint8Array> {
    const res = await this.http(`/server/files/config/${path.split("/").map(encodeURIComponent).join("/")}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** Put a file in the config folder, replacing the one there. */
  async writeConfigFile(path: string, bytes: Uint8Array): Promise<void> {
    const slash = path.lastIndexOf("/");
    const dir = slash >= 0 ? path.slice(0, slash) : "";
    const name = path.slice(slash + 1);
    const boundary = `----pretty-print-${randomUUID()}`;
    const field = (key: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`;
    const head = Buffer.from(
      `${field("root", "config")}${dir ? field("path", dir) : ""}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name.replace(/["\r\n]/g, "_")}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const body = Buffer.concat([head, bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    await this.http("/server/files/upload", {
      method: "POST",
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, "Content-Length": String(body.length) },
      body,
      timeoutMs: uploadTimeoutMs(body.length),
    });
  }

  /** Klipper's FIRMWARE_RESTART: it reads the config files again and resets the boards, so pin and stepper changes take too. */
  async restartKlipper(): Promise<void> {
    await this.http("/printer/firmware_restart", { method: "POST" });
  }

  /** Moonraker's own restart; the link reconnects on its own. */
  async restartMoonraker(): Promise<void> {
    await this.http("/server/restart", { method: "POST" });
  }

  async control(action: "pause" | "resume" | "stop") {
    await this.http(`/printer/print/${action === "stop" ? "cancel" : action}`, {
      method: "POST",
    });
  }

  /** Klipper's M112: heaters and motors off at once; the firmware then waits for a restart. */
  async emergencyStop() {
    await this.http("/printer/emergency_stop", { method: "POST" });
  }

  /**
   * Moonraker's temperature store: one reading a second for the last 20
   * minutes of every heater. Thinned to one every two seconds, keyed as the
   * screens key them (t0, t1… on a toolchanger, else nozzle; bed).
   */
  async tempHistory(): Promise<TempSample[]> {
    const res = await this.http("/server/temperature_store");
    const body = (await res.json()) as { result?: Record<string, { temperatures?: number[]; targets?: number[] }> };
    const store = body.result ?? {};
    const tools = (this.state.toolheads ?? []).length > 0;
    const series: Array<[string, number[], number[] | undefined]> = [];
    for (const [name, entry] of Object.entries(store)) {
      const m = /^extruder(\d*)$/.exec(name);
      const key = m ? (tools ? `t${Number(m[1] || 0)}` : m[1] ? null : "nozzle") : name === "heater_bed" ? "bed" : null;
      if (key && Array.isArray(entry.temperatures)) series.push([key, entry.temperatures, entry.targets]);
    }
    const length = Math.max(0, ...series.map(([, t]) => t.length));
    const now = Date.now();
    const tenth = (n: number) => Math.round(n * 10) / 10;
    const out: TempSample[] = [];
    // From the newest backwards, so every other reading lands on "now".
    for (let back = 0; back < length; back += TEMP_EVERY_MS / 1000) {
      const r: TempSample["r"] = {};
      for (const [key, temps, targets] of series) {
        const i = temps.length - 1 - back;
        const v = temps[i];
        if (i < 0 || v == null || !Number.isFinite(v)) continue;
        const target = targets?.[i];
        r[key] = [tenth(v), target && target > 0 ? tenth(target) : null];
      }
      if (Object.keys(r).length > 0) out.push({ t: now - back * 1000, r });
    }
    return out.reverse();
  }

  /** The objects Klipper knows in this print (exclude_object), or null when it has no [exclude_object] or the file defines none. */
  printObjects(): PrintObject[] | null {
    if (!isObject(this.status.exclude_object)) return null;
    const objects = klipperObjects(this.status.exclude_object);
    return objects.length ? objects : null;
  }

  /** The file it is printing, as Moonraker names it under gcodes/ (folders included), or null. */
  get printFileName(): string | null {
    const ps = isObject(this.status.print_stats) ? this.status.print_stats : {};
    return typeof ps.filename === "string" && ps.filename ? ps.filename : null;
  }

  /** The whole G-code it is printing, read from the printer, to find where each object is. Null when it can't be had. */
  async printGcode(maxBytes: number): Promise<string | null> {
    const name = this.printFileName;
    if (!name) return null;
    try {
      const res = await fetch(`${this.base}/server/files/gcodes/${name.split("/").map(encodeURIComponent).join("/")}`, { headers: this.headers(), signal: AbortSignal.timeout(120_000) });
      if (!res.ok || Number(res.headers.get("content-length") ?? 0) > maxBytes) return null;
      const text = await res.text();
      return text.length <= maxBytes ? text : null;
    } catch {
      return null;
    }
  }

  /** Klipper's EXCLUDE_OBJECT, one line per name. Names come only from its own list (see print-objects.ts). */
  async skipObjects(ids: string[]) {
    if (ids.some((id) => !/^[^\s;"'=]+$/.test(id))) throw new Error("That object's name can't be sent to Klipper.");
    await this.gcode(ids.map((id) => `EXCLUDE_OBJECT NAME=${id}`));
  }

  async firmwareRestart() {
    await this.http("/printer/firmware_restart", { method: "POST" });
  }

  private gcode(lines: string[]) {
    return this.http(
      `/printer/gcode/script?script=${encodeURIComponent(lines.join("\n"))}`,
      { method: "POST" },
    );
  }

  async home() {
    await this.gcode(["G28"]);
  }

  async jog(axis: "x" | "y" | "z", mm: number) {
    await this.gcode([
      "G91",
      `G1 ${axis.toUpperCase()}${mm} F${axis === "z" ? 600 : 6000}`,
      "G90",
    ]);
  }

  async extrude(mm: number) {
    await this.gcode(["M83", `G1 E${mm} F300`]);
  }

  async setTemp(heater: "nozzle" | "bed", celsius: number, tool?: number) {
    await this.gcode([
      heater === "bed"
        ? `M140 S${celsius}`
        : `M104 S${celsius}${tool === undefined ? "" : ` T${tool}`}`,
    ]);
  }

  /** A toolchanger (2+ extruders that report a state), once the printer has said so. */
  get hasToolchanger() {
    return (this.state.toolheads ?? []).some(
      (t) => t.state !== null && t.state !== undefined,
    );
  }

  async toolheadAction(index: number, action: ToolheadAction) {
    if (!this.hasToolchanger)
      throw new Error("This printer has no toolheads to change from here.");
    if (!(this.state.toolheads ?? []).some((t) => t.index === index))
      throw new Error("That toolhead does not exist.");
    await this.gcode(toolheadGcode(index, action));
  }

  /**
   * The U1's camera sleeps until asked. camera.start_monitor (websocket only,
   * as Snapmaker's own slicer sends it) makes it write a fresh monitor.jpg
   * about once a second for a few minutes.
   */
  async wakeCamera() {
    if (!isU1(this.config.model)) return;
    await this.rpc("camera.start_monitor", { domain: "lan", interval: 0 });
  }

  /** The U1's stock camera: a JPEG snapshot served on port 80. */
  private get snapshotUrl() {
    return `http://${this.config.host}/server/files/camera/monitor.jpg`;
  }

  async camera() {
    if (isU1(this.config.model))
      return { kind: "snapshot" as const, url: this.snapshotUrl };
    try {
      const res = await this.http("/server/webcams/list");
      const body = (await res.json()) as any;
      const cam = (body?.result?.webcams ?? []).find(
        (c: Json) => c.enabled !== false && str(c.stream_url),
      );
      if (cam) {
        const url: string = cam.stream_url;
        if (/^https?:\/\//i.test(url)) return { kind: "mjpeg" as const, url };
        // A path like /webcam/?action=stream is served by the web page's nginx on port 80, not by Moonraker.
        return {
          kind: "mjpeg" as const,
          url: `http://${this.config.host}${url.startsWith("/") ? url : `/${url}`}`,
        };
      }
    } catch {
      /* fall through to the snapshot */
    }
    try {
      const res = await fetch(this.snapshotUrl, {
        signal: AbortSignal.timeout(4000),
      });
      const ok =
        res.ok && /image\/jpeg/i.test(res.headers.get("content-type") ?? "");
      void res.body?.cancel();
      if (ok) return { kind: "snapshot" as const, url: this.snapshotUrl };
    } catch {
      /* no camera */
    }
    return null;
  }
}

const isU1 = (model?: string | null) => /\bu1\b/i.test(model ?? "");
