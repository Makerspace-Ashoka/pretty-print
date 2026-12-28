import { describe, expect, it } from "vitest";

import { bestFilament, trayProfile, type Printer } from "@client/pages/plate-builder/choices";
import { matchTray } from "../src/server/profile-match";

const esun = { id: "1", name: "eSUN PLA+ @Voron", filamentType: "PLA", filamentId: null, colours: [{ colourId: "red" }, { colourId: "blue" }] };
const other = { id: "2", name: "eSUN PETG @Voron", filamentType: "PETG", filamentId: null, colours: [{ colourId: "red" }] };

describe("the one spool of a Voron with Pretty Screen", () => {
  it("matches an eSUN profile and its colour like a Bambu tray does", () => {
    expect(matchTray({ type: "PLA", colour: "#FF0000", infoIdx: null }, [other, esun])).toMatchObject({ profileName: "eSUN PLA+ @Voron", colourId: "red" });
    expect(matchTray({ type: "PLA Silk", colour: "#0000FF", infoIdx: null }, [esun, other])).toMatchObject({ profileName: "eSUN PLA+ @Voron" });
  });
  it("matches nothing for an empty spool", () => {
    expect(matchTray({ type: null, colour: null, infoIdx: null }, [esun])).toBeNull();
  });
  it("starts the plate builder on the loaded filament's profile, as for a Bambu", () => {
    const printer = {
      reportsFilament: true,
      defaultProcess: "0.2 @Voron",
      filaments: [
        { name: "eSUN PLA basic", type: "PLA", mine: true, colours: ["red"] },
        { name: "eSUN PLA+ @Voron", type: "PLA", mine: true, colours: ["red"] },
      ],
      trays: [{ tray: 254, label: "Spool", type: "PLA", profileName: "eSUN PLA+ @Voron", colourId: "red", colourHex: "#FF0000", colourStops: null, extruder: 0 }],
    } as unknown as Printer;
    expect(trayProfile(printer, "PLA", "red")).toBe("eSUN PLA+ @Voron");
    expect(bestFilament(printer, "PLA", "red")).toBe("eSUN PLA+ @Voron");
    // Nothing set on the printer: the best profile, as before.
    expect(bestFilament({ ...printer, trays: [] } as Printer, "PLA", "red")).toBe("eSUN PLA basic");
  });
});
