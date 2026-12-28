import mqtt from "mqtt";

import { SPEED_MODES, type SpeedMode } from "@shared/printer-state";
import { knownFamily } from "@shared/tray-match";

/*
 * A Voron's own touchscreen, Pretty Screen, over MQTT (TLS on 8883, user "maker", the access code as password; the
 * protocol is in the pretty-screen repo's host/README.md). It is a second connection beside Moonraker's: it adds the
 * loaded filament, the fan and the speed mode, and says nothing about whether the printer itself is online.
 */

export type ScreenStatus = "connecting" | "online" | "refused" | "offline";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** What one report says, every field checked; a field it left out or got wrong is null (or undefined for the light). */
export type ScreenReport = {
  online: boolean;
  /** Percent, 0 to 100. */
  fan: number | null;
  /** Null when the speed is something in between. */
  speedMode: SpeedMode | null;
  /** Undefined: no chamber light (or an older Pretty Screen that says nothing of one). Null: it has one but its controller does not answer. */
  light: boolean | null | undefined;
  /** What is set on the printer: type (its material), colour "#RRGGBB", brand and colour name. Null when none is set. */
  filament: { type: string; colour: string | null; brand: string | null; colourName: string | null } | null;
};

/** "#RRGGBB" from "ff6a13", "#FF6A13" or "#FF6A13FF"; null for anything else. */
function colourOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const hex = raw.trim().replace(/^#/, "");
  return /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex) ? `#${hex.slice(0, 6).toUpperCase()}` : null;
}

/** A report from the printer, or null when it is not one (no `online` flag, not an object). Never throws. */
export function readScreenReport(raw: unknown): ScreenReport | null {
  if (!isObject(raw) || typeof raw.online !== "boolean") return null;
  const fan = typeof raw.fan === "number" && Number.isFinite(raw.fan) ? Math.min(100, Math.max(0, Math.round(raw.fan))) : null;
  const mode = isObject(raw.speed) ? raw.speed.mode : null;
  const speedMode = (SPEED_MODES as readonly unknown[]).includes(mode) ? (mode as SpeedMode) : null;
  const light = typeof raw.light === "boolean" ? raw.light : raw.light === null ? null : undefined;
  let filament: ScreenReport["filament"] = null;
  if (isObject(raw.filament)) {
    const said = str(raw.filament.type);
    const kind = str(raw.filament.family);
    // A type that names no material ("Silk") with a family that does: the family says what it is.
    const type = said && !knownFamily(said) && knownFamily(kind) ? knownFamily(kind) : (said ?? kind);
    if (type) filament = { type, colour: colourOf(raw.filament.colour), brand: str(raw.filament.brand), colourName: str(raw.filament.colourName) };
  }
  return { online: raw.online, fan, speedMode, light, filament };
}

/** The part of an MQTT client this needs, so a fake can stand in for it in tests. */
export interface ScreenClient {
  on(event: string, listener: (...args: any[]) => void): unknown;
  subscribe(topic: string): unknown;
  publish(topic: string, message: string, options: { qos: 0 | 1 }, callback: (error?: Error | null) => void): unknown;
  end(force?: boolean): unknown;
  readonly connected: boolean;
}
export type ScreenConnect = (options: { host: string; accessCode: string }) => ScreenClient;

const realConnect: ScreenConnect = ({ host, accessCode }) =>
  mqtt.connect({
    host,
    port: 8883,
    protocol: "mqtts",
    username: "maker",
    password: accessCode,
    // The printer presents a self-signed certificate.
    rejectUnauthorized: false,
    reconnectPeriod: 10_000,
    connectTimeout: 8_000,
    clientId: `pretty-print-${Math.random().toString(16).slice(2, 10)}`,
  }) as unknown as ScreenClient;

let connector: ScreenConnect = realConnect;
/** Tests only: the way a connection is made. Called with nothing, back to the real one. */
export function useScreenConnector(connect?: ScreenConnect) {
  connector = connect ?? realConnect;
}

/** The access code was not accepted (MQTT "not authorised" or "bad user name or password"). */
const isRefusal = (error: Error & { code?: string | number }) => {
  const code = Number(error.code);
  return code === 4 || code === 5 || code === 134 || code === 135 || /not authori[sz]ed|bad user ?name or password/i.test(error.message);
};

/** Pretty Screen's codes: 8 letters and digits, without the ones that look alike. */
export const SCREEN_CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

let sequence = 0;

export type ScreenEvents = {
  /** The connection's status changed, or a report came (null: none now, as when the status is not online). */
  update(status: ScreenStatus, report: ScreenReport | null): void;
};

export class PrettyScreen {
  private client: ScreenClient | null = null;
  private serial: string | null = null;
  private refused = false;
  private stopped = true;
  status: ScreenStatus = "connecting";
  report: ScreenReport | null = null;
  private replies = new Map<string, { done: (reply: Json) => void; fail: (error: Error) => void }>();

  constructor(
    private readonly config: { host: string; accessCode: string },
    private readonly events: ScreenEvents,
  ) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.refused = false;
    const client = connector(this.config);
    this.client = client;
    client.on("connect", () => {
      if (this.client !== client) return;
      this.refused = false;
      client.subscribe("device/+/report");
      // Back after a drop: not online until its report says so.
      if (this.status !== "connecting" && this.status !== "online") this.change("connecting");
    });
    client.on("message", (topic: string, payload: Buffer) => {
      if (this.client === client) this.onMessage(topic, payload);
    });
    client.on("error", (error: Error & { code?: string | number }) => {
      if (this.client !== client) return;
      if (isRefusal(error)) this.change("refused");
      else if (!this.refused) this.change("offline");
    });
    client.on("close", () => {
      if (this.client !== client) return;
      this.failAll(new Error("Pretty Screen is not connected."));
      if (!this.refused) this.change("offline");
    });
  }

  stop() {
    this.stopped = true;
    const client = this.client;
    this.client = null;
    this.failAll(new Error("Pretty Screen is not connected."));
    client?.end(true);
  }

  private change(status: ScreenStatus, report: ScreenReport | null = null) {
    if (status === "refused") this.refused = true;
    this.status = status;
    this.report = status === "online" ? report : null;
    this.events.update(this.status, this.report);
  }

  private onMessage(topic: string, payload: Buffer) {
    const m = /^device\/([^/]+)\/report$/.exec(topic);
    if (!m) return;
    let message: unknown;
    try {
      message = JSON.parse(payload.toString("utf8"));
    } catch {
      return;
    }
    if (!isObject(message)) return;
    // The first printer heard from is the one: its serial is what requests are addressed to.
    if (this.serial === null) this.serial = m[1]!;
    else if (this.serial !== m[1]) return;
    if (isObject(message.reply)) return this.onReply(message.reply);
    const report = readScreenReport(message);
    if (!report) return;
    this.change(report.online ? "online" : "offline", report);
  }

  private onReply(reply: Json) {
    const id = typeof reply.sequence_id === "string" ? reply.sequence_id : typeof reply.sequence_id === "number" ? String(reply.sequence_id) : null;
    const waiting = id === null ? undefined : this.replies.get(id);
    if (!waiting) return;
    if (reply.ok === false) waiting.fail(new Error(str(reply.message) ?? "Pretty Screen refused."));
    else waiting.done(reply);
  }

  private failAll(error: Error) {
    for (const waiting of [...this.replies.values()]) waiting.fail(error);
  }

  /** Send a command and wait for the reply with the same sequence id. Throws the printer's own message when it refuses. */
  request(command: string, fields: Json = {}, timeoutMs = 8000): Promise<Json> {
    const client = this.client;
    if (!client || !client.connected || !this.serial || this.status !== "online") return Promise.reject(new Error("Pretty Screen is not connected."));
    const id = String(++sequence);
    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.replies.delete(id);
        reject(new Error("Pretty Screen did not answer."));
      }, timeoutMs);
      this.replies.set(id, {
        done: (reply) => {
          clearTimeout(timer);
          this.replies.delete(id);
          resolve(reply);
        },
        fail: (error) => {
          clearTimeout(timer);
          this.replies.delete(id);
          reject(error);
        },
      });
      client.publish(`device/${this.serial}/request`, JSON.stringify({ sequence_id: id, command, ...fields }), { qos: 0 }, (error) => {
        if (error) this.replies.get(id)?.fail(new Error("Pretty Screen is not connected."));
      });
    });
  }
}

/**
 * Is this code the one on the printer's Pretty Screen? Connects, waits for its report (up to `timeoutMs`) and lets go.
 * "refused": the code was not accepted. "offline": nothing answered, or the printer behind the screen is gone.
 */
export function checkScreenCode(host: string, accessCode: string, timeoutMs = 6000): Promise<"ok" | "refused" | "offline"> {
  return new Promise((resolve) => {
    let done = false;
    const screen: PrettyScreen = new PrettyScreen({ host, accessCode }, {
      update(status) {
        if (status === "connecting") return;
        finish(status === "online" ? "ok" : status);
      },
    });
    const timer = setTimeout(() => finish("offline"), timeoutMs);
    function finish(answer: "ok" | "refused" | "offline") {
      if (done) return;
      done = true;
      clearTimeout(timer);
      screen.stop();
      resolve(answer);
    }
    screen.start();
  });
}
