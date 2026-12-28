import { describe, expect, it } from "vitest";

import { stillOn } from "@shared/still-on";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000);
const printing = { status: "printing" as const, taskName: "P-AAAAA", sentAt: ago(60) };
const live = (gcodeState: string | null, subtask: string | null = null, connection = "online") => ({ connection, gcodeState, subtask });

describe("whether a plate is still on its printer", () => {
  it("is on while the printer runs it", () => {
    expect(stillOn(printing, live("RUNNING", "P-AAAAA"), NOW)).toBe("on");
    expect(stillOn(printing, live("PAUSE", "P-AAAAA"), NOW)).toBe("on");
  });
  it("is off once the printer has nothing on, or runs another print", () => {
    expect(stillOn(printing, live("IDLE"), NOW)).toBe("off");
    expect(stillOn(printing, live("FINISH", "P-BBBBB"), NOW)).toBe("off");
    expect(stillOn(printing, live("RUNNING", "P-BBBBB"), NOW)).toBe("off");
  });
  it("is not known when the printer does not say", () => {
    expect(stillOn(printing, null, NOW)).toBe("unknown");
    expect(stillOn(printing, live(null), NOW)).toBe("unknown");
    expect(stillOn(printing, live("IDLE", null, "offline"), NOW)).toBe("unknown");
    expect(stillOn({ ...printing, taskName: null }, live("RUNNING", "x"), NOW)).toBe("unknown");
  });
  it("counts a send of a moment ago as on, before the printer reports it", () => {
    expect(stillOn({ ...printing, status: "sending", sentAt: ago(1) }, live("IDLE"), NOW)).toBe("on");
    expect(stillOn({ ...printing, status: "sending", sentAt: ago(30) }, live("IDLE"), NOW)).toBe("off");
  });
});
