import { describe, expect, it } from "vitest";

import { chooseFiles, diffFiles, restoreBlock, safeRelative, shouldKeep } from "@server/printer-backup-files";
import { BACKUP_MAX_FILE, BACKUP_MAX_TOTAL } from "@shared/printer-backups";

describe("shouldKeep", () => {
  it("keeps ordinary config files", () => {
    expect(shouldKeep({ path: "printer.cfg", size: 5000 })).toBe(true);
    expect(shouldKeep({ path: "macros/park.cfg", size: 10 })).toBe(true);
  });
  it("skips Klipper's dated autosave copies in any folder", () => {
    expect(shouldKeep({ path: "printer-20261227_140501.cfg", size: 10 })).toBe(false);
    expect(shouldKeep({ path: "old/printer-20261227_140501.cfg", size: 10 })).toBe(false);
    expect(shouldKeep({ path: "printer-2026.cfg", size: 10 })).toBe(true);
  });
  it("skips files over the single-file cap", () => {
    expect(shouldKeep({ path: "a.cfg", size: BACKUP_MAX_FILE })).toBe(true);
    expect(shouldKeep({ path: "a.cfg", size: BACKUP_MAX_FILE + 1 })).toBe(false);
  });
  it("skips unsafe paths", () => {
    expect(shouldKeep({ path: "../x.cfg", size: 1 })).toBe(false);
  });
});

describe("safeRelative", () => {
  it("accepts relative paths", () => expect(safeRelative("a/b/c.cfg")).toBe(true));
  it.each(["", "/etc/passwd", "../a", "a/../b", "a//b", "a\\b", "./a", "a/", "a/."])("refuses %j", (p) => expect(safeRelative(p)).toBe(false));
});

describe("chooseFiles", () => {
  it("stops before the total passes its cap", () => {
    const big = BACKUP_MAX_FILE;
    const files = Array.from({ length: 12 }, (_, i) => ({ path: `f${i}.cfg`, size: big }));
    const out = chooseFiles(files);
    expect(out.length).toBe(Math.floor(BACKUP_MAX_TOTAL / big));
    expect(out.reduce((s, f) => s + f.size, 0)).toBeLessThanOrEqual(BACKUP_MAX_TOTAL);
  });
  it("drops filtered files without counting them", () => {
    const out = chooseFiles([{ path: "printer-20261227_140501.cfg", size: 1 }, { path: "printer.cfg", size: 1 }]);
    expect(out.map((f) => f.path)).toEqual(["printer.cfg"]);
  });
});

describe("diffFiles", () => {
  const backup = [
    { path: "printer.cfg", size: 1, sha256: "a" },
    { path: "macros.cfg", size: 1, sha256: "b" },
    { path: "gone.cfg", size: 1, sha256: "c" },
    { path: "locked.cfg", size: 1, sha256: "d" },
  ];
  it("lists changed and missing files, and counts read-only ones apart", () => {
    const current = new Map([
      ["printer.cfg", { sha256: "a", writable: true }],
      ["macros.cfg", { sha256: "x", writable: true }],
      ["locked.cfg", { sha256: "zzz", writable: false }],
    ]);
    expect(diffFiles(backup, current)).toEqual({ changed: ["macros.cfg", "gone.cfg"], readOnly: 1 });
  });
  it("finds nothing when all match", () => {
    const current = new Map(backup.map((f) => [f.path, { sha256: f.sha256, writable: true }]));
    expect(diffFiles(backup, current)).toEqual({ changed: [], readOnly: 0 });
  });
});

describe("restoreBlock", () => {
  it("blocks when offline or printing", () => {
    expect(restoreBlock(null)).toMatch(/not connected/);
    expect(restoreBlock({ connection: "offline", gcodeState: null })).toMatch(/not connected/);
    for (const s of ["RUNNING", "PREPARE", "PAUSE"]) expect(restoreBlock({ connection: "online", gcodeState: s })).toMatch(/printing/);
  });
  it("allows an idle printer", () => {
    expect(restoreBlock({ connection: "online", gcodeState: "IDLE" })).toBeNull();
    expect(restoreBlock({ connection: "online", gcodeState: null })).toBeNull();
  });
});
