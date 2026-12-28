import { useEffect, useMemo, useState } from "react";

import { usePrintObjects, useSkipObjects } from "@client/lib/api";
import { Button, IconButton } from "@client/ui/button";
import { Checkbox } from "@client/ui/checkbox";
import { Dialog } from "@client/ui/overlay";
import { useToast } from "@client/ui/toast";
import type { PrinterView } from "@shared/api";
import { skipBlocked, skipProblem, type PrintObject } from "@shared/print-objects";

/**
 * Skip objects in the running print, as Bambu Studio and Mainsail offer:
 * a square button with the struck-through box, then the bed seen from
 * above with each object on it. Pick the ones that went wrong; the printer
 * leaves them out from here on and finishes the rest.
 */
export function SkipObjectsButton({ printer }: { printer: PrinterView }) {
  const [open, setOpen] = useState(false);
  const problem = skipBlocked(printer);
  return (
    <>
      <IconButton
        icon="skip"
        kind="plain"
        size="s"
        label={problem ? `Skip objects. ${problem}` : "Skip objects"}
        disabled={problem !== null}
        onClick={() => setOpen(true)}
      />
      {open && <SkipDialog printer={printer} onClose={() => setOpen(false)} />}
    </>
  );
}

function SkipDialog({ printer, onClose }: { printer: PrinterView; onClose: () => void }) {
  const objects = usePrintObjects(printer.code, true);
  const skip = useSkipObjects();
  const toast = useToast();
  const [picked, setPicked] = useState<string[]>([]);
  /** Sent, and the printer has not said yet that it skipped them. */
  const [sent, setSent] = useState<string[]>([]);

  const list = useMemo(() => objects.data?.objects ?? [], [objects.data]);
  // Once the printer names them as skipped they are no longer on their way; anything it skipped can't be picked.
  useEffect(() => {
    setSent((s) => s.filter((id) => list.some((o) => o.id === id && !o.skipped)));
    setPicked((p) => p.filter((id) => list.some((o) => o.id === id && !o.skipped)));
  }, [list]);

  const shown: PrintObject[] = list.map((o) => (sent.includes(o.id) ? { ...o, skipped: true } : o));
  const problem = picked.length ? skipProblem(picked, shown) : null;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const run = async () => {
    try {
      await skip.mutateAsync({ code: printer.code, ids: picked });
      setSent((s) => [...s, ...picked]);
      setPicked([]);
    } catch (error) {
      toast.oops(error);
    }
  };

  const why = objects.data?.problem ?? null;
  const left = shown.filter((o) => !o.skipped).length;
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Skip objects on ${printer.name}`}
      width="46rem"
      top
      footer={
        <>
          <Button onClick={onClose}>{sent.length || list.some((o) => o.skipped) ? "Done" : "Keep printing"}</Button>
          {!why && list.length > 0 && (
            <Button kind="danger" icon="skip" disabled={picked.length === 0 || problem !== null} title={problem ?? undefined} busy={skip.isPending && "Skipping"} onClick={() => void run()}>
              {picked.length <= 1 ? "Skip object" : `Skip ${picked.length} objects`}
            </Button>
          )}
        </>
      }
    >
      {objects.isPending ? (
        <p className="m-0 text-quiet">Reading the objects in this print…</p>
      ) : objects.isError ? (
        <p className="m-0 text-fail-deep">{(objects.error as Error).message}</p>
      ) : why ? (
        <p className="m-0 text-quiet">{why}</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,15rem)]">
          <BedMap printer={printer} objects={shown} picked={picked} onPick={toggle} />
          <div className="min-w-0">
            <p className="m-0 text-[0.86rem] text-quiet">
              Pick what went wrong. It stops printing those and finishes the other {left === 1 ? "one" : left}. Skipped objects can't be brought back.
            </p>
            <ul className="m-0 mt-3 flex max-h-[22rem] list-none flex-col gap-1 overflow-y-auto p-0">
              {shown.map((o) => (
                <li key={o.id} className={`flex items-center gap-2 py-0.5 ${o.skipped ? "text-faint" : ""}`}>
                  <Checkbox checked={o.skipped || picked.includes(o.id)} disabled={o.skipped} label={o.name} onChange={() => toggle(o.id)} />
                  <span className={`min-w-0 flex-1 truncate text-[0.9rem] ${o.skipped ? "line-through" : ""}`} title={o.name}>
                    {o.name}
                  </span>
                  {o.skipped ? (
                    <span className="flex-none text-[0.78rem]">{sent.includes(o.id) ? "Skipping…" : "Skipped"}</span>
                  ) : (
                    o.current && <span className="flex-none text-[0.78rem] font-semibold text-flame">Printing</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** The bed from above, front at the bottom, with each object's outline: click one to pick it. */
function BedMap({ printer, objects, picked, onPick }: { printer: PrinterView; objects: PrintObject[]; picked: string[]; onPick: (id: string) => void }) {
  const { width, depth, origin } = printer.bed;
  const [ox, oy] = origin ?? [0, 0];
  const points = objects.flatMap((o) => o.outline ?? []);
  const minX = Math.min(-ox, ...points.map((p) => p[0]));
  const minY = Math.min(-oy, ...points.map((p) => p[1]));
  const maxX = Math.max(width - ox, ...points.map((p) => p[0]));
  const maxY = Math.max(depth - oy, ...points.map((p) => p[1]));
  const pad = Math.max(maxX - minX, maxY - minY) * 0.03;
  // SVG's y runs down; the bed's runs back.
  const at = ([x, y]: [number, number]) => `${x},${maxY - y}`;
  const noOutlines = objects.every((o) => !o.outline);

  if (noOutlines) return <p className="m-0 self-center text-[0.86rem] text-quiet">The printer did not say where each object is on the bed. Pick them from the list.</p>;

  return (
    <svg viewBox={`${minX - pad} ${-pad} ${maxX - minX + 2 * pad} ${maxY - minY + 2 * pad}`} className="px w-full bg-well [--px-c:var(--color-rule)]" role="group" aria-label="The bed, seen from above">
      <rect x={-ox} y={maxY - (depth - oy)} width={width} height={depth} className="fill-card stroke-rule" strokeWidth={1} strokeDasharray="4 3" />
      {objects.map((o) => {
        if (!o.outline) return null;
        const on = picked.includes(o.id);
        const cx = o.outline.reduce((a, p) => a + p[0], 0) / o.outline.length;
        const cy = o.outline.reduce((a, p) => a + p[1], 0) / o.outline.length;
        // The outline is what is clicked, faint; the first layer's walls from the G-code show the real shape over it.
        const area = o.skipped ? "fill-text/5 stroke-faint/50" : on ? "fill-back/25 stroke-back-deep/40" : o.current ? "fill-flame/25 stroke-flame/40" : "fill-flame/5 stroke-text/20 hover:fill-flame/20";
        const ink = o.skipped ? "stroke-faint" : on ? "stroke-back-deep" : o.current ? "stroke-flame" : "stroke-text";
        const hasPaths = Boolean(o.paths?.length);
        return (
          <g key={o.id} className={o.skipped ? "" : "cursor-pointer"} onClick={o.skipped ? undefined : () => onPick(o.id)}>
            <polygon points={o.outline.map(at).join(" ")} className={hasPaths ? area : area.replace(/\/(20|40|50)/g, "")} strokeWidth={hasPaths ? 0.6 : on ? 2 : 1.2} strokeDasharray={o.skipped ? "3 2" : undefined}>
              <title>{o.skipped ? `${o.name} (skipped)` : o.name}</title>
            </polygon>
            {o.paths?.map((run, k) => (
              <polyline key={k} points={run.map(at).join(" ")} className={`fill-none ${ink}`} strokeWidth={on ? 0.9 : 0.6} strokeLinejoin="round" strokeLinecap="round" opacity={o.skipped ? 0.5 : 1} pointerEvents="none" />
            ))}
            {(on || o.skipped) && (
              <path d={`M${cx - 4},${maxY - cy - 4}L${cx + 4},${maxY - cy + 4}M${cx + 4},${maxY - cy - 4}L${cx - 4},${maxY - cy + 4}`} className={on ? "stroke-back-deep" : "stroke-faint"} strokeWidth={1.6} pointerEvents="none" />
            )}
          </g>
        );
      })}
    </svg>
  );
}
