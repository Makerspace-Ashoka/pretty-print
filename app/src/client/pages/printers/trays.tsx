import { Tag } from "@client/ui/badge";
import { Spool3D } from "@client/ui/spool";
import type { AmsTray } from "@shared/printer-state";

import { slotName } from "./words";

const Heading = () => <div className="mb-2 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">Loaded filament</div>;

/** In place of the spools: why the printer is not saying what is loaded. */
export function TraysUnknown({ why }: { why: string }) {
  return (
    <div>
      <Heading />
      <p role="status" className="m-0 text-[0.9rem] text-quiet">
        {why}
      </p>
    </div>
  );
}

/** What is in each slot of the filament box, drawn as little spools. */
export function Trays({ trays, using }: { trays: AmsTray[]; using: number | null }) {
  return (
    <div className="@container">
      <Heading />
      <ul aria-label="Loaded filament" className="m-0 grid list-none grid-cols-2 gap-2 p-0 @3xl:grid-cols-4">
        {trays.map((tray) => {
          const inUse = tray.index === using;
          return (
            <li
              key={tray.index}
              aria-label={`${slotName(tray, trays)}: ${tray.type ?? "empty"}${tray.colourName ? `, ${tray.colourName}` : ""}${tray.type && tray.remain != null ? `, ${tray.remain}% left` : ""}${inUse ? ", in use" : ""}`}
              className={`px flex min-w-0 items-center gap-2.5 bg-well p-2.5 ${trays.length === 1 ? "col-span-2 " : ""}${inUse ? "[--px-b:2px] [--px-c:var(--color-run)]" : "[--px-c:var(--color-rule)]"}`}
            >
              <Spool3D colour={tray.colour} colours={tray.colours} remain={tray.remain} turning={inUse} empty={!tray.type} size={76} className="-mx-1.5" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
                  <span className="font-mono text-[0.76rem] font-semibold text-quiet">{slotName(tray, trays)}</span>
                  {inUse && <Tag className="!h-4 !px-1 !text-[0.66rem]">In use</Tag>}
                </span>
                <span className={`truncate text-[0.88rem] font-semibold ${tray.type ? "" : "text-faint"}`}>{tray.type ?? "Empty"}</span>
                {tray.colourName && (
                  <span className="text-[0.78rem] leading-tight text-quiet">
                    {tray.colourName}
                  </span>
                )}
                {tray.type && tray.remain != null ? (
                  <span className="tnum text-[0.78rem] text-quiet">{tray.remain}% left</span>
                ) : tray.type && !tray.colourName ? (
                  <span className="text-[0.78rem] text-faint">—</span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
