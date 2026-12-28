import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import { PretendLink } from "../src/server/bambu/pretend";
import { PrinterLink, lightNodesOf, lightOf } from "../src/server/bambu/link";
import { MoonrakerLink, findLight, ledOn } from "../src/server/links/moonraker";
import { useScreenConnector } from "../src/server/links/pretty-screen";
import { senseFilament } from "../src/server/filament-sense-rules";

class FakeClient extends EventEmitter {
  connected = false;
  published: Array<{ topic: string; message: any }> = [];
  subscribe() {}
  publish(topic: string, message: string, _o: unknown, cb: (e?: Error | null) => void) {
    this.published.push({ topic, message: JSON.parse(message) });
    cb();
  }
  end() {
    this.connected = false;
  }
  open() {
    this.connected = true;
    this.emit("connect");
  }
  say(body: unknown) {
    this.emit("message", "device/M-BK2A/report", Buffer.from(JSON.stringify(body)));
  }
}

const idle = { print_stats: { state: "standby", filename: "" }, webhooks: { state: "ready" }, heater_bed: { temperature: 24, target: 0 }, extruder: { temperature: 25, target: 0 }, toolhead: { extruder: "extruder", homed_axes: "xyz" } };
const printing = { ...idle, print_stats: { state: "printing", filename: "P-AB12CD.gcode" } };
const screenReport = { online: true, serial: "M-BK2A", fan: 40, speed: { percent: 100, mode: "sport" }, light: true, filament: { type: "PLA", family: "PLA", brand: "eSUN", colourName: "Fire Red", colour: "#FF0000", nozzle: 0 } };

/** A link with a fake Pretty Screen behind it, and Moonraker fed by hand (nothing is ever dialled). */
function voron(accessCode: string | null = "ABCD2345") {
  const client = new FakeClient();
  useScreenConnector(() => client as any);
  const link = new MoonrakerLink({ host: "printer.invalid", accessCode });
  const inner = link as any;
  inner.screen?.start();
  client.open();
  return { link, client, inner };
}

afterEach(() => useScreenConnector());

describe("a Klipper printer with Pretty Screen", () => {
  it("shows connecting from the start and no trays until the screen says so", () => {
    const { link } = voron();
    expect(link.state.screen).toEqual({ status: "connecting" });
    expect(link.state.trays).toEqual([]);
    expect(link.state.fan).toBeUndefined();
  });

  it("fills one external spool, the fan and the speed mode from a report", () => {
    const { link, client } = voron();
    client.say(screenReport);
    expect(link.state.screen).toEqual({ status: "online" });
    expect(link.state.fan).toBe(40);
    expect(link.state.speedMode).toBe("sport");
    expect(link.state.trays).toEqual([{ index: 254, unit: -1, slot: 0, extruder: 0, type: "PLA", colour: "#FF0000", name: "eSUN Fire Red", colourName: "Fire Red", infoIdx: null, remain: null }]);
    expect(link.state.trayNow).toBeNull();
    expect(link.state.light).toBe(true);
  });

  it("is the same tray with nothing in it when none is saved", () => {
    const { link, client } = voron();
    client.say({ ...screenReport, filament: null });
    expect(link.state.trays).toEqual([{ index: 254, unit: -1, slot: 0, extruder: 0, type: null, colour: null, name: null, colourName: null, infoIdx: null, remain: null }]);
  });

  it("keeps the spool through Moonraker's own updates, and feeds from it while printing or paused", () => {
    const { link, client, inner } = voron();
    client.say(screenReport);
    inner.apply(idle);
    expect(link.state.connection).toBe("online");
    expect(link.state.trays).toHaveLength(1);
    expect(link.state.trayNow).toBeNull();
    inner.apply(printing);
    expect(link.state.trayNow).toBe(254);
    inner.apply({ print_stats: { state: "paused" } });
    expect(link.state.trayNow).toBe(254);
    client.say({ ...screenReport, filament: null });
    expect(link.state.trayNow).toBeNull();
  });

  it("never changes the printer's connection or error when the screen drops, is refused or comes back", () => {
    const { link, client, inner } = voron();
    inner.apply(idle);
    client.say(screenReport);
    const was = { connection: link.state.connection, error: link.state.error, at: link.state.lastReportAt };
    client.emit("close");
    expect(link.state.screen).toEqual({ status: "offline" });
    expect(link.state.trays).toEqual([]);
    expect(link.state.fan).toBeUndefined();
    expect(link.state.speedMode).toBeUndefined();
    expect(link.state).toMatchObject({ connection: was.connection, error: was.error, lastReportAt: was.at });
    client.emit("error", Object.assign(new Error("Not authorized"), { code: 5 }));
    expect(link.state.screen).toEqual({ status: "refused" });
    expect(link.state).toMatchObject({ connection: "online", error: null });
    client.open();
    client.say(screenReport);
    expect(link.state.screen).toEqual({ status: "online" });
    expect(link.state.connection).toBe("online");
  });

  it("drops the trays when the report says the printer behind the screen is gone", () => {
    const { link, client } = voron();
    client.say(screenReport);
    client.say({ ...screenReport, online: false });
    expect(link.state.screen).toEqual({ status: "offline" });
    expect(link.state.trays).toEqual([]);
  });

  it("is exactly as before without a code: no screen, no trays", async () => {
    const { link, inner } = voron(null);
    expect(inner.screen).toBeNull();
    inner.apply(idle);
    expect(link.state.screen).toBeUndefined();
    expect(link.state.trays).toEqual([]);
    expect(link.state.light).toBeUndefined();
    await expect(link.tune({ fan: 10 })).rejects.toThrow("not set up");
  });

  it("keeps a toolchanger's own toolheads", () => {
    const { link, client, inner } = voron();
    client.say(screenReport);
    inner.apply({ ...idle, extruder1: { temperature: 20, target: 0, state: "PARKED" }, extruder: { temperature: 20, target: 0, state: "PARKED" } });
    expect(link.state.toolheads?.length).toBe(2);
    expect(link.state.trays).toEqual([]);
  });

  it("sends the fan and the speed over the screen's MQTT", async () => {
    const { link, client } = voron();
    client.say(screenReport);
    const fan = link.tune({ fan: 55 });
    client.say({ reply: { sequence_id: client.published[0]!.message.sequence_id, ok: true } });
    await fan;
    expect(client.published[0]).toMatchObject({ topic: "device/M-BK2A/request", message: { command: "set_fan", percent: 55 } });
    const speed = link.tune({ speed: "silent" });
    client.say({ reply: { sequence_id: client.published[1]!.message.sequence_id, ok: false, message: "Not now." } });
    await expect(speed).rejects.toThrow("Not now.");
    expect(client.published[1]!.message).toMatchObject({ command: "set_speed", mode: "silent" });
  });

  it("stops the screen with the link", () => {
    const { link, client } = voron();
    link.stop();
    expect(client.connected).toBe(false);
  });
});

describe("what a Klipper printer's light is", () => {
  const names = ["print_stats", "gcode_macro IDLE_CHAMBER_LIGHT", "gcode_macro PRINTING_CHAMBER_LIGHT", "led cavity_led", "output_pin caselight", "gcode_macro set_nozzle_leds_on", "gcode_macro set_nozzle_leds_off", "neopixel sb_leds"];
  it("prefers the wled chamber strip with its macro", () => {
    expect(findLight(names, true)).toEqual({ kind: "wled", idle: "IDLE_CHAMBER_LIGHT", printing: "PRINTING_CHAMBER_LIGHT" });
    expect(findLight(["gcode_macro IDLE_CHAMBER_LIGHT"], true)).toEqual({ kind: "wled", idle: "IDLE_CHAMBER_LIGHT", printing: null });
  });
  it("needs both the strip and the macro", () => {
    expect(findLight(["gcode_macro IDLE_CHAMBER_LIGHT"], false)).toBeNull();
    expect(findLight(names, false)?.kind).toBe("led");
    expect(findLight(["print_stats"], true)).toBeNull();
  });
  it("then a led, neopixel or dotstar named like a light, then a pin", () => {
    expect(findLight(["led cavity_led", "output_pin caselight"], false)).toEqual({ kind: "led", name: "cavity_led", object: "led cavity_led" });
    expect(findLight(["neopixel sb_leds", "dotstar Chamber"], false)).toEqual({ kind: "led", name: "Chamber", object: "dotstar Chamber" });
    expect(findLight(["output_pin fan_x", "output_pin caselight"], false)).toEqual({ kind: "pin", name: "caselight", object: "output_pin caselight" });
  });
  it("then the nozzle light macros, matched without regard to case", () => {
    expect(findLight(["gcode_macro SET_NOZZLE_LEDS_ON", "gcode_macro Set_Nozzle_Leds_Off", "neopixel sb_leds"], false)).toEqual({ kind: "nozzle", on: "SET_NOZZLE_LEDS_ON", off: "Set_Nozzle_Leds_Off", pixels: ["neopixel sb_leds"] });
    expect(findLight(["gcode_macro set_nozzle_leds_on"], false)).toBeNull();
  });
  it("tells a lit led from the colour data", () => {
    expect(ledOn([[0, 0, 0, 0]])).toBe(false);
    expect(ledOn([[0, 0, 0, 1]])).toBe(true);
    expect(ledOn([[1, 0, 0]])).toBe(true);
    expect(ledOn("x")).toBeNull();
    expect(ledOn([])).toBeNull();
    // The nozzle chain: eight rainbow LEDs without white do not count; a white one above half does.
    const rainbow = Array.from({ length: 8 }, (_, i) => [i / 8, 0.5, 0.2]);
    expect(ledOn(rainbow, true)).toBe(false);
    expect(ledOn([...rainbow, [0, 0, 0, 0.4]], true)).toBe(false);
    expect(ledOn([...rainbow, [0, 0, 0, 0.9]], true)).toBe(true);
  });
});

/** A link holding a light of the given kind, with Moonraker's calls recorded. */
function lit(kind: any, answers: { rpc?: (method: string, params?: any) => any } = {}, accessCode: string | null = null) {
  const client = new FakeClient();
  useScreenConnector(() => client as any);
  const link = new MoonrakerLink({ host: "printer.invalid", accessCode });
  const inner = link as any;
  if (accessCode) {
    inner.screen.start();
    client.open();
  }
  inner.socket = { readyState: 1, close() {} };
  inner.lightKind = kind;
  inner.stopped = false;
  const rpcs: Array<[string, any, any]> = [];
  const scripts: string[][] = [];
  inner.rpc = vi.fn(async (method: string, params?: any, timeout?: number) => {
    rpcs.push([method, params, timeout]);
    return answers.rpc ? answers.rpc(method, params) : { status: {} };
  });
  inner.gcode = vi.fn(async (lines: string[]) => void scripts.push(lines));
  const changes = vi.fn();
  link.onChange(changes);
  return { link, inner, rpcs, scripts, changes, client };
}

describe("switching a Klipper printer's light", () => {
  it("wled: on is the macro (the printing one while printing), off is Moonraker's wled.off with 15 s to answer", async () => {
    const strips = { strips: { chamber: { status: "off", error: null } } };
    const { link, inner, rpcs, scripts } = lit({ kind: "wled", idle: "IDLE_CHAMBER_LIGHT", printing: "PRINTING_CHAMBER_LIGHT" }, { rpc: () => strips });
    await link.setLight(true);
    expect(scripts).toEqual([["IDLE_CHAMBER_LIGHT"]]);
    inner.state = { ...inner.state, gcodeState: "RUNNING" };
    await link.setLight(true);
    expect(scripts[1]).toEqual(["PRINTING_CHAMBER_LIGHT"]);
    await link.setLight(false);
    expect(rpcs).toContainEqual(["machine.wled.off", { chamber: "" }, 15000]);
    inner.stopLight();
  });
  it("wled: a brightness error from Moonraker means it did go off; any other error is an error", async () => {
    const { link, inner } = lit({ kind: "wled", idle: "IDLE_CHAMBER_LIGHT", printing: null }, {
      rpc: (m) => {
        if (m === "machine.wled.off") throw new Error("Unable to read brightness");
        return { strips: { chamber: { status: "off" } } };
      },
    });
    await expect(link.setLight(false)).resolves.toBeUndefined();
    inner.rpc = vi.fn(async () => {
      throw new Error("The printer did not answer.");
    });
    await expect(link.setLight(false)).rejects.toThrow("did not answer");
    inner.stopLight();
  });
  it("a led: SET_LED with all four channels", async () => {
    const { link, scripts, inner } = lit({ kind: "led", name: "cavity_led", object: "led cavity_led" });
    await link.setLight(true);
    await link.setLight(false);
    expect(scripts).toEqual([["SET_LED LED=cavity_led RED=1 GREEN=1 BLUE=1 WHITE=1"], ["SET_LED LED=cavity_led RED=0 GREEN=0 BLUE=0 WHITE=0"]]);
    inner.stopLight();
  });
  it("a pin: SET_PIN", async () => {
    const { link, scripts, inner } = lit({ kind: "pin", name: "caselight", object: "output_pin caselight" });
    await link.setLight(true);
    await link.setLight(false);
    expect(scripts).toEqual([["SET_PIN PIN=caselight VALUE=1"], ["SET_PIN PIN=caselight VALUE=0"]]);
    inner.stopLight();
  });
  it("the nozzle lights: their macros", async () => {
    const { link, scripts, inner } = lit({ kind: "nozzle", on: "set_nozzle_leds_on", off: "set_nozzle_leds_off", pixels: [] });
    await link.setLight(true);
    await link.setLight(false);
    expect(scripts).toEqual([["set_nozzle_leds_on"], ["set_nozzle_leds_off"]]);
    inner.stopLight();
  });
  it("reads the state back right after switching, and only tells anyone when it changed", async () => {
    let on = false;
    const { link, inner, changes } = lit({ kind: "led", name: "cavity_led", object: "led cavity_led" }, { rpc: () => ({ status: { "led cavity_led": { color_data: [[0, 0, 0, on ? 1 : 0]] } } }) });
    await inner.refreshLight();
    expect(link.state.light).toBe(false);
    const after = changes.mock.calls.length;
    await inner.refreshLight();
    await inner.refreshLight();
    expect(changes.mock.calls.length).toBe(after);
    on = true;
    await link.setLight(true);
    expect(link.state.light).toBe(true);
    expect(changes.mock.calls.length).toBe(after + 1);
    inner.stopLight();
  });
  it("reads a wled strip, a pin and the nozzle chain", async () => {
    const wled = lit({ kind: "wled", idle: "I", printing: null }, { rpc: () => ({ strips: { chamber: { status: "on" } } }) });
    await wled.inner.refreshLight();
    expect(wled.link.state.light).toBe(true);
    const pin = lit({ kind: "pin", name: "p", object: "output_pin p" }, { rpc: () => ({ status: { "output_pin p": { value: 0 } } }) });
    await pin.inner.refreshLight();
    expect(pin.link.state.light).toBe(false);
    const rainbow = Array.from({ length: 8 }, () => [0.3, 0.3, 0.3]);
    const nozzle = lit({ kind: "nozzle", on: "a", off: "b", pixels: ["neopixel sb"] }, { rpc: () => ({ status: { "neopixel sb": { color_data: [...rainbow, [0, 0, 0, 1]] } } }) });
    await nozzle.inner.refreshLight();
    expect(nozzle.link.state.light).toBe(true);
  });
  it("says null when it cannot be told, and keeps the last answer through a failed read", async () => {
    const odd = lit({ kind: "wled", idle: "I", printing: null }, { rpc: () => ({ strips: { chamber: { status: "weird" } } }) });
    await odd.inner.refreshLight();
    expect(odd.link.state.light).toBeNull();
    const { link, inner } = lit({ kind: "pin", name: "p", object: "output_pin p" }, { rpc: () => ({ status: { "output_pin p": { value: 1 } } }) });
    await inner.refreshLight();
    inner.rpc = async () => {
      throw new Error("The printer did not answer.");
    };
    await inner.refreshLight();
    expect(link.state.light).toBe(true);
  });
  it("has no light key at all when there is none to switch", async () => {
    const link = new MoonrakerLink({ host: "printer.invalid" });
    expect((link.state as any).light).toBeUndefined();
    await expect(link.setLight(true)).rejects.toThrow("no light");
  });
});

describe("Pretty Screen's light wins over Moonraker's", () => {
  const wled = { kind: "wled", idle: "IDLE_CHAMBER_LIGHT", printing: null };
  const strips = { strips: { chamber: { status: "off" } } };
  it("takes the state from its report and switches it with set_light", async () => {
    const { link, inner, client, scripts, rpcs } = lit(wled, { rpc: () => strips }, "ABCD2345");
    await inner.refreshLight();
    expect(link.state.light).toBe(false);
    client.say({ ...screenReport, light: true });
    expect(link.state.light).toBe(true);
    const done = link.setLight(false);
    client.say({ reply: { sequence_id: client.published[0]!.message.sequence_id, ok: true } });
    await done;
    expect(client.published[0]!.message).toMatchObject({ command: "set_light", on: false });
    expect(scripts).toEqual([]);
    expect(rpcs.some(([m]) => m === "machine.wled.off")).toBe(false);
    inner.stopLight();
  });
  it("null means its controller does not answer: state null, still switchable, and its refusal is the message", async () => {
    const { link, client, inner } = lit(wled, { rpc: () => strips }, "ABCD2345");
    client.say({ ...screenReport, light: null });
    expect(link.state.light).toBeNull();
    const done = link.setLight(true);
    client.say({ reply: { sequence_id: client.published[0]!.message.sequence_id, ok: false, message: "The chamber light does not answer. Check that its controller has power." } });
    await expect(done).rejects.toThrow("The chamber light does not answer. Check that its controller has power.");
    inner.stopLight();
  });
  it("a missing key falls through to Moonraker's ways; so does a screen that is not online", async () => {
    const { link, client, inner, scripts } = lit(wled, { rpc: () => strips }, "ABCD2345");
    const { light: _l, ...noLight } = screenReport;
    client.say(noLight);
    await inner.refreshLight();
    expect(link.state.light).toBe(false);
    await link.setLight(true);
    expect(scripts).toEqual([["IDLE_CHAMBER_LIGHT"]]);
    client.say({ ...screenReport, online: false });
    await link.setLight(true);
    expect(scripts).toHaveLength(2);
    expect(client.published).toEqual([]);
    inner.stopLight();
  });
  it("is the only light a printer with no Moonraker one has, and goes when the key does", () => {
    const { link, client } = voron();
    client.say({ ...screenReport, light: false });
    expect(link.state.light).toBe(false);
    const { light: _l, ...noLight } = screenReport;
    client.say(noLight);
    expect((link.state as any).light).toBeUndefined();
  });
});

describe("a Bambu printer's light", () => {
  const report = (lights: unknown) => Buffer.from(JSON.stringify({ print: { command: "push_status", gcode_state: "IDLE", lights_report: lights } }));
  it("reads chamber light nodes only", () => {
    expect(lightNodesOf({ lights_report: [{ node: "chamber_light", mode: "on" }, { node: "work_light", mode: "on" }, { node: "chamber_light2", mode: "off" }, { node: 5 }, "x"] })).toEqual([
      { node: "chamber_light", mode: "on" },
      { node: "chamber_light2", mode: "off" },
    ]);
    expect(lightOf({})).toBeUndefined();
    expect(lightOf({ lights_report: [{ node: "work_light", mode: "on" }] })).toBeUndefined();
    expect(lightOf({ lights_report: [{ node: "chamber_light", mode: "off" }] })).toBe(false);
    expect(lightOf({ lights_report: [{ node: "chamber_light", mode: "flashing" }] })).toBe(true);
    expect(lightOf({ lights_report: "garbage" })).toBeUndefined();
  });
  it("puts it in the state, and leaves it out when nothing is reported", () => {
    const link = new PrinterLink({ host: "h", serial: "S", accessCode: "c" });
    (link as any).onMessage(report([{ node: "chamber_light", mode: "on" }]));
    expect(link.state.light).toBe(true);
    const bare = new PrinterLink({ host: "h", serial: "S", accessCode: "c" });
    (bare as any).onMessage(Buffer.from(JSON.stringify({ print: { command: "push_status", gcode_state: "IDLE" } })));
    expect(bare.state.light).toBeUndefined();
  });
  it("publishes a ledctrl for each chamber light it reports", async () => {
    const link = new PrinterLink({ host: "h", serial: "S", accessCode: "c" });
    const sent: any[] = [];
    link.publish = async (m) => void sent.push(m);
    (link as any).onMessage(report([{ node: "chamber_light", mode: "off" }, { node: "chamber_light2", mode: "off" }, { node: "work_light", mode: "off" }]));
    await link.setLight(true);
    expect(sent).toHaveLength(2);
    expect(sent[0].system).toMatchObject({ command: "ledctrl", led_node: "chamber_light", led_mode: "on", led_on_time: 500, led_off_time: 500, loop_times: 0, interval_time: 0 });
    expect(sent[1].system).toMatchObject({ led_node: "chamber_light2", led_mode: "on" });
    expect(typeof sent[0].system.sequence_id).toBe("string");
    await link.setLight(false);
    expect(sent[2].system.led_mode).toBe("off");
  });
  it("refuses when no light is reported", async () => {
    const link = new PrinterLink({ host: "h", serial: "S", accessCode: "c" });
    await expect(link.setLight(true)).rejects.toThrow("no light");
  });
  it("the pretend printer has one that switches", async () => {
    const link = new PretendLink({ twoNozzles: false, nozzle: 0.4 });
    link.start();
    expect(link.state.light).toBe(false);
    await link.setLight(true);
    expect(link.state.light).toBe(true);
    await link.setLight(false);
    expect(link.state.light).toBe(false);
    link.stop();
  });
});

describe("noticing a Pretty Screen printer", () => {
  it("answers true the moment the link has a screen, before Moonraker has said anything", () => {
    const { link } = voron();
    expect(senseFilament("moonraker", { ...link.state, connection: "connecting", lastReportAt: null })).toBe(true);
    const bare = voron(null).link;
    expect(senseFilament("moonraker", { ...bare.state, connection: "connecting", lastReportAt: null })).toBeNull();
  });
});
