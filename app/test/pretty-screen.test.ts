import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import { PrettyScreen, SCREEN_CODE, checkScreenCode, readScreenReport, useScreenConnector, type ScreenClient, type ScreenStatus } from "../src/server/links/pretty-screen";

class FakeClient extends EventEmitter implements ScreenClient {
  connected = false;
  subscribed: string[] = [];
  published: Array<{ topic: string; message: any }> = [];
  ended = false;
  subscribe(topic: string) {
    this.subscribed.push(topic);
  }
  publish(topic: string, message: string, _options: unknown, callback: (error?: Error | null) => void) {
    this.published.push({ topic, message: JSON.parse(message) });
    callback();
  }
  end() {
    this.ended = true;
    this.connected = false;
  }
  open() {
    this.connected = true;
    this.emit("connect");
  }
  say(body: unknown, serial = "M-BK2A") {
    this.emit("message", `device/${serial}/report`, Buffer.from(typeof body === "string" ? body : JSON.stringify(body)));
  }
}

const report = { online: true, serial: "M-BK2A", fan: 40, speed: { percent: 100, mode: "standard" }, light: true, filament: { type: "PLA", family: "PLA", brand: "eSUN", colourName: "Red", colour: "#FF0000", nozzle: 0 } };

function screen() {
  const client = new FakeClient();
  useScreenConnector(() => client);
  const seen: Array<{ status: ScreenStatus; report: ReturnType<typeof readScreenReport> }> = [];
  const s = new PrettyScreen({ host: "printer.invalid", accessCode: "ABCD2345" }, { update: (status, r) => seen.push({ status, report: r }) });
  s.start();
  return { client, s, seen };
}

afterEach(() => {
  useScreenConnector();
  vi.useRealTimers();
});

describe("reading a report", () => {
  it("maps every field", () => {
    expect(readScreenReport(report)).toEqual({ online: true, fan: 40, speedMode: "standard", light: true, filament: { type: "PLA", colour: "#FF0000", brand: "eSUN", colourName: "Red" } });
  });
  it("tolerates an older Pretty Screen with no light, and no filament", () => {
    const { light: _l, filament: _f, ...older } = report;
    expect(readScreenReport(older)).toEqual({ online: true, fan: 40, speedMode: "standard", light: undefined, filament: null });
    expect(readScreenReport({ ...report, light: null })?.light).toBeNull();
    expect(readScreenReport({ ...report, filament: null })?.filament).toBeNull();
  });
  it("turns garbage into nothing, never an error", () => {
    for (const bad of [null, 7, "x", [], {}, { online: "yes" }]) expect(readScreenReport(bad)).toBeNull();
    const odd = readScreenReport({ online: true, fan: "fast", speed: { mode: "warp" }, light: "on", filament: { type: 5, colour: "red" } });
    expect(odd).toEqual({ online: true, fan: null, speedMode: null, light: undefined, filament: null });
    expect(readScreenReport({ online: true, fan: 250 })?.fan).toBe(100);
    expect(readScreenReport({ online: true, fan: -3 })?.fan).toBe(0);
    expect(readScreenReport({ online: true, fan: NaN })?.fan).toBeNull();
    // A spool with a type but a garbled colour is still a spool.
    expect(readScreenReport({ online: true, filament: { type: "PETG", colour: "nope" } })?.filament).toEqual({ type: "PETG", colour: null, brand: null, colourName: null });
  });
  it("reads a type that names no material from its family", () => {
    expect(readScreenReport({ online: true, filament: { type: "Silk", family: "PLA" } })?.filament?.type).toBe("PLA");
    expect(readScreenReport({ online: true, filament: { type: "PLA Silk", family: "PLA" } })?.filament?.type).toBe("PLA Silk");
    expect(readScreenReport({ online: true, filament: { family: "PETG" } })?.filament?.type).toBe("PETG");
  });
  it("knows a code of its own alphabet", () => {
    expect(SCREEN_CODE.test("ABCD2345")).toBe(true);
    for (const bad of ["abcd2345", "ABCD234", "ABCD23450", "ABCDI234", "ABCD0234", "ABCDL234"]) expect(SCREEN_CODE.test(bad)).toBe(false);
  });
});

describe("the connection", () => {
  it("subscribes to every device's report and is online once a report says so", () => {
    const { client, s, seen } = screen();
    expect(s.status).toBe("connecting");
    client.open();
    expect(client.subscribed).toEqual(["device/+/report"]);
    client.say(report);
    expect(s.status).toBe("online");
    expect(seen.at(-1)?.report?.fan).toBe(40);
  });
  it("is refused with a wrong code, and stays so across the close that follows", () => {
    const { client, s } = screen();
    client.emit("error", Object.assign(new Error("Connection refused: Not authorized"), { code: 5 }));
    expect(s.status).toBe("refused");
    client.emit("close");
    expect(s.status).toBe("refused");
    // A good connection later clears it.
    client.open();
    expect(s.status).toBe("connecting");
  });
  it("is offline when nothing answers, or the report says the printer is gone", () => {
    const { client, s } = screen();
    client.emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
    expect(s.status).toBe("offline");
    client.open();
    client.say(report);
    expect(s.status).toBe("online");
    client.say({ ...report, online: false });
    expect(s.status).toBe("offline");
    expect(s.report).toBeNull();
    client.say(report);
    client.emit("close");
    expect(s.status).toBe("offline");
  });
  it("ignores messages that are not reports, and printers that are not the first heard", () => {
    const { client, s } = screen();
    client.open();
    client.say("not json");
    client.say({ nonsense: true });
    client.emit("message", "device/M-BK2A/request", Buffer.from(JSON.stringify(report)));
    expect(s.status).toBe("connecting");
    client.say(report);
    client.say({ ...report, online: false }, "M-OTHER");
    expect(s.status).toBe("online");
  });
});

describe("requests", () => {
  it("are sent with a sequence id to the serial heard, and resolve on the matching reply", async () => {
    const { client, s } = screen();
    client.open();
    client.say(report);
    const a = s.request("set_fan", { percent: 30 });
    const b = s.request("set_speed", { mode: "sport" });
    const [first, second] = client.published;
    expect(first!.topic).toBe("device/M-BK2A/request");
    expect(first!.message).toMatchObject({ command: "set_fan", percent: 30 });
    expect(second!.message.sequence_id).not.toBe(first!.message.sequence_id);
    // Answered out of order: each gets its own.
    client.say({ reply: { sequence_id: second!.message.sequence_id, command: "set_speed", ok: true } });
    client.say({ reply: { sequence_id: first!.message.sequence_id, command: "set_fan", ok: true, data: 1 } });
    await expect(b).resolves.toMatchObject({ command: "set_speed" });
    await expect(a).resolves.toMatchObject({ data: 1 });
  });
  it("throw the printer's own words when it says no", async () => {
    const { client, s } = screen();
    client.open();
    client.say(report);
    const p = s.request("set_filament", {});
    client.say({ reply: { sequence_id: client.published[0]!.message.sequence_id, ok: false, message: "A print is running." } });
    await expect(p).rejects.toThrow("A print is running.");
  });
  it("time out", async () => {
    vi.useFakeTimers();
    const { client, s } = screen();
    client.open();
    client.say(report);
    const p = s.request("set_light", { on: true }, 3000);
    const seen = expect(p).rejects.toThrow("Pretty Screen did not answer.");
    await vi.advanceTimersByTimeAsync(3001);
    await seen;
    // A late reply is ignored.
    client.say({ reply: { sequence_id: client.published[0]!.message.sequence_id, ok: true } });
  });
  it("are refused when not connected or not online, and fail when the link drops or stops", async () => {
    const { client, s } = screen();
    await expect(s.request("get")).rejects.toThrow("not connected");
    client.open();
    await expect(s.request("get")).rejects.toThrow("not connected");
    client.say(report);
    const waiting = s.request("get");
    client.emit("close");
    await expect(waiting).rejects.toThrow("not connected");
    client.open();
    client.say(report);
    const again = s.request("get");
    s.stop();
    await expect(again).rejects.toThrow("not connected");
    expect(client.ended).toBe(true);
  });
  it("say nothing after it is stopped", () => {
    const { client, s, seen } = screen();
    s.stop();
    const before = seen.length;
    client.say(report);
    client.emit("close");
    expect(seen.length).toBe(before);
  });
});

describe("trying a code", () => {
  it("says ok when the report comes", async () => {
    const client = new FakeClient();
    useScreenConnector(() => {
      setTimeout(() => {
        client.open();
        client.say(report);
      }, 0);
      return client;
    });
    await expect(checkScreenCode("printer.invalid", "ABCD2345", 500)).resolves.toBe("ok");
    expect(client.ended).toBe(true);
  });
  it("says refused for a wrong code", async () => {
    const client = new FakeClient();
    useScreenConnector(() => {
      setTimeout(() => client.emit("error", Object.assign(new Error("Connection refused: Not authorized"), { code: 5 })), 0);
      return client;
    });
    await expect(checkScreenCode("printer.invalid", "ABCD2345", 500)).resolves.toBe("refused");
  });
  it("says offline when nothing answers in time, or the printer is gone", async () => {
    useScreenConnector(() => new FakeClient());
    await expect(checkScreenCode("printer.invalid", "ABCD2345", 30)).resolves.toBe("offline");
    const gone = new FakeClient();
    useScreenConnector(() => {
      setTimeout(() => {
        gone.open();
        gone.say({ ...report, online: false });
      }, 0);
      return gone;
    });
    await expect(checkScreenCode("printer.invalid", "ABCD2345", 500)).resolves.toBe("offline");
  });
});
