import { describe, expect, it } from "vitest";

import { HELD_MS, createHeld } from "@client/lib/held";
import type { PrinterView } from "@shared/api";
import type { PrinterState } from "@shared/printer-state";

const printer = (live: Partial<PrinterState>, code = "M-1") => ({ code, live: { connection: "online", light: true, fan: 40, speedMode: "standard", ...live } }) as unknown as PrinterView;

describe("what was just asked of a printer", () => {
  it("shows at once and holds over late reports, then gives way to the printer's own word", () => {
    let now = 0;
    const held = createHeld(() => now);
    const { ask, list } = held.ask("M-1", { light: false }, [printer({}), printer({}, "M-2")]);
    expect(list.map((p) => p.live!.light)).toEqual([false, true]);
    // However long the command takes to go over.
    now = 60_000;
    expect(held.over([printer({})])[0]!.live!.light).toBe(false);
    held.sent(ask);
    now += HELD_MS - 1;
    expect(held.over([printer({})])[0]!.live!.light).toBe(false);
    now += 2;
    expect(held.over([printer({})])[0]!.live!.light).toBe(true);
  });

  it("goes back to what the printer last said when it is refused", () => {
    const held = createHeld(() => 0);
    const { ask, list } = held.ask("M-1", { fan: 80 }, [printer({})]);
    held.over([printer({ fan: 50 })]);
    expect(held.failed(ask, list)[0]!.live!.fan).toBe(50);
    expect(held.over([printer({ fan: 50 })])[0]!.live!.fan).toBe(50);
  });

  it("keeps the newest of two quick presses, even when the first one fails", () => {
    const held = createHeld(() => 0);
    const first = held.ask("M-1", { speedMode: "sport" }, [printer({})]);
    const second = held.ask("M-1", { speedMode: "silent" }, first.list);
    expect(held.failed(first.ask, second.list)[0]!.live!.speedMode).toBe("silent");
    expect(held.failed(second.ask, second.list)[0]!.live!.speedMode).toBe("standard");
  });

  it("adds nothing to a printer that is offline or no longer has it", () => {
    const held = createHeld(() => 0);
    held.ask("M-1", { light: false }, [printer({})]);
    expect(held.over([printer({ connection: "offline" })])[0]!.live!.light).toBe(true);
    expect(held.over([printer({ light: undefined })])[0]!.live!.light).toBeUndefined();
  });

  it("takes a pushed report for one printer and leaves the others' held values alone", () => {
    const held = createHeld(() => 0);
    const two = [{ ...printer({}), id: "1" }, { ...printer({}, "M-2"), id: "2" }];
    const { ask, list } = held.ask("M-2", { fan: 80 }, two);
    const after = held.report(list, { 1: printer({ fan: 55 }).live! });
    expect(after.map((p) => p.live!.fan)).toEqual([55, 80]);
    // M-2 has not reported: refused, it goes back to what it really said.
    expect(held.failed(ask, after)[1]!.live!.fan).toBe(40);
    expect(held.report(list, { 2: printer({ fan: 60 }).live! })[1]!.live!.fan).toBe(60);
  });
});
