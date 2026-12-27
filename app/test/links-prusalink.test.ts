import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { extractGcode } from "../src/server/links/gcode-file";
import { PrusaLinkLink, prusaState } from "../src/server/links/prusalink";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const status = (state: string, extra = {}) => ({ printer: { state, temp_nozzle: 215.2, target_nozzle: 215, temp_bed: 60, target_bed: 60 }, ...extra });

describe("prusaState", () => {
  it("maps idle", () => {
    const s = prusaState(status("IDLE"));
    expect(s.gcodeState).toBe("IDLE");
    expect(s.error).toBeNull();
    expect(s.nozzleTemp).toBe(215.2);
    expect(s.bedTarget).toBe(60);
  });
  it("maps printing with progress and the job name", () => {
    const s = prusaState(status("PRINTING"), { id: 7, progress: 42, time_remaining: 1800, file: { name: "P-AB12CD.gcode" } });
    expect(s.gcodeState).toBe("RUNNING");
    expect(s.percent).toBe(42);
    expect(s.remainingMinutes).toBe(30);
    expect(s.subtask).toBe("P-AB12CD");
  });
  it("prefers display_name over the short 8.3 name", () => {
    expect(prusaState(status("PRINTING"), { file: { name: "P-AB12~1.GCO", display_name: "P-AB12CD.gcode" } }).subtask).toBe("P-AB12CD");
  });

  it("falls back to display_name", () => {
    expect(prusaState(status("PRINTING"), { file: { display_name: "box.bgcode" } }).subtask).toBe("box");
  });
  it("maps paused, finished and stopped", () => {
    expect(prusaState(status("PAUSED")).gcodeState).toBe("PAUSE");
    expect(prusaState(status("FINISHED")).gcodeState).toBe("FINISH");
    expect(prusaState(status("STOPPED")).gcodeState).toBe("FAILED");
  });
  it("maps attention to a pause with a message", () => {
    const s = prusaState(status("ATTENTION"));
    expect(s.gcodeState).toBe("PAUSE");
    expect(s.error).toBe("It needs attention at the printer.");
  });
  it("maps an error to FAILED with a message", () => {
    const s = prusaState(status("ERROR"));
    expect(s.gcodeState).toBe("FAILED");
    expect(s.error).toBeTruthy();
  });
});

describe("extractGcode", () => {
  const dir = mkdtempSync(join(tmpdir(), "links-"));
  it("writes plate 1's G-code to a plain file", () => {
    const threeMf = join(dir, "a.3mf");
    writeFileSync(threeMf, zipSync({ "Metadata/plate_1.gcode": strToU8("G28\nG1 X1\n"), "3D/3dmodel.model": strToU8("<model/>") }));
    const out = join(dir, "a.gcode");
    extractGcode(threeMf, out);
    expect(readFileSync(out, "utf8")).toBe("G28\nG1 X1\n");
  });
  it("says so when the G-code is missing", () => {
    const threeMf = join(dir, "b.3mf");
    writeFileSync(threeMf, zipSync({ "3D/3dmodel.model": strToU8("<model/>") }));
    expect(() => extractGcode(threeMf, join(dir, "b.gcode"))).toThrow(/no G-code/);
  });
});

describe("printFile", () => {
  it("streams the file with its length, and shows how far it has got until it is done", async () => {
    let put: { length?: string; chunked?: string; got: number; headers: Record<string, unknown> } | null = null;
    const server = createServer((req, res) => {
      if (req.method === "GET") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(status("IDLE")));
      let got = 0;
      req.on("data", (c: Buffer) => (got += c.length));
      req.on("end", () => {
        put = { length: req.headers["content-length"], chunked: req.headers["transfer-encoding"], got, headers: req.headers };
        res.writeHead(201).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const file = join(mkdtempSync(join(tmpdir(), "prusa-")), "P-AB12C.gcode");
      writeFileSync(file, Buffer.alloc(1_000_000, 0x47));
      const link = new PrusaLinkLink({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, apiKey: "maker:pw" });
      const seen: Array<number | null> = [];
      link.onChange((s) => seen.push(s.upload ? s.upload.fraction : null));
      await link.printFile(file, "P-AB12C.gcode");
      expect(put).toMatchObject({ length: "1000000", got: 1_000_000 });
      expect(put!.chunked).toBeUndefined();
      expect(put!.headers["print-after-upload"]).toBe("?1");
      expect(seen[0]).toBe(0);
      expect(seen).toContain(1);
      expect(seen.at(-1)).toBeNull();
      expect(link.state.upload).toBeNull();
    } finally {
      server.close();
    }
  });
});
