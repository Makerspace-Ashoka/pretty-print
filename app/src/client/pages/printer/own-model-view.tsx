import { useEffect, useMemo, useState, type KeyboardEvent } from "react";

import { uploadMeshUrl } from "@client/lib/api";
import { useModel } from "@client/three/use-model";
import { Button } from "@client/ui/button";
import { PixelIcon } from "@client/ui/pixel/icons";
import type { Upload } from "@shared/api";
import { matrixOf } from "@shared/geometry/placement";
import type { PrinterBed } from "@shared/geometry/printers";
import { plateReach } from "@shared/geometry/reach";
import type { LoadedModel } from "@shared/geometry/types";

import { mirror, moveTo, placeAll, refit, rescale, settle, startLayout, troubles, turn, type Models } from "../plate-builder/layout";
import { Stage } from "../plate-builder/stage";
import { BarButton, MirrorButton } from "../plate-builder/toolbar";
import { TOOLS, toolForKey, type Tool } from "../plate-builder/tools";
import type { OwnPlacement } from "./calibrate-logic";

/*
 * The bed of the calibrate box's printer with one uploaded model on it, from
 * the plate builder's own pieces: lay it on a face, rotate it, scale it,
 * mirror it, drag it. Loaded only once a model is up, so the printer page stays light.
 */

/** The plate builder's tools that make sense for one model: no painting, cloning or removing. */
const HERE: readonly Tool[] = ["flat", "turn", "scale", "mirror"];
const SHOWN = TOOLS.filter((t) => HERE.includes(t.tool));

type Props = {
  upload: Upload;
  bed: PrinterBed;
  colour: string;
  /** The send box is open over it: Escape is its own then. */
  paused: boolean;
  onPlace: (placement: OwnPlacement | null) => void;
};

export default function OwnModelView({ upload, ...rest }: Props) {
  // The slicer's own mesh, so the placement made here is the one it slices (a 3MF's raw frame may differ).
  const state = useModel(uploadMeshUrl(upload.id), "stl");
  if (state.status === "error") {
    return (
      <div className="grid size-full place-items-center p-6">
        <div className="flex max-w-[22rem] flex-col items-center gap-3 text-center">
          <p role="alert" className="m-0 flex items-start gap-1.5 text-[0.86rem] font-medium text-back-deep">
            <PixelIcon name="warning" size={12} className="mt-[3px] flex-none" />
            {state.message}
          </p>
          <Button size="s" icon="undo" onClick={state.retry}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  if (state.status === "loading") {
    const share = state.progress.fraction;
    return (
      <div className="grid size-full place-items-center">
        <p className="tnum m-0 text-[0.9rem] text-quiet">Opening the model{share == null ? "…" : ` ${Math.round(share * 100)}%`}</p>
      </div>
    );
  }
  return <OnBed upload={upload} model={state.model} {...rest} />;
}

function OnBed({ upload, model, bed, colour, paused, onPlace }: Props & { model: LoadedModel }) {
  const id = upload.id;
  const models: Models = useMemo(() => ({ [id]: model }), [id, model]);
  // One copy of one part; it finds its own spot on the bed (or waits beside it, if it is bigger than the bed).
  const [layout, setLayout] = useState(() => settle(startLayout([{ id, copies: 1 }]), models, bed));
  // Another bed for the same printer (its settings changed): slide it back on.
  const [onBedOf, setOnBedOf] = useState(bed);
  if (onBedOf !== bed) {
    setOnBedOf(bed);
    setLayout((l) => refit(l, models, bed));
  }
  const placed = useMemo(() => placeAll(layout, models), [layout, models]);
  const trouble = useMemo(() => troubles(placed, bed), [placed, bed]);
  const item = placed[0] ?? null;
  const copy = item?.copy.id ?? null;

  // It starts picked, so the tools are right there.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(copy ? [copy] : []));
  const [tool, setTool] = useState<Tool | null>(null);
  const pickTool = (next: Tool | null) => {
    if (next && copy && !selected.has(copy)) setSelected(new Set([copy]));
    setTool(next);
  };

  // Where it stands, for the box: what to send, and whether it fits.
  useEffect(() => {
    onPlace(
      item && {
        upload: id,
        matrix: matrixOf(item.transform),
        trouble: trouble.get(item.copy.id) ?? null,
        reach: plateReach([item.transform.world], bed),
        size: [...item.transform.world.size],
      },
    );
  }, [item, trouble, bed, id, onPlace]);
  useEffect(() => () => onPlace(null), [onPlace]);

  // While a tool is in use, Escape lets go of it instead of closing the box (a box under the send box is left alone).
  useEffect(() => {
    if (!tool || paused) return;
    const listen = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.('[role="listbox"], [role="menu"]')) return;
      e.preventDefault();
      // A box being typed in puts its number back first (see the panels' own Escape).
      if (!el?.closest?.("input")) setTool(null);
    };
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, [tool, paused]);

  // L, R, S and M pick a tool, as in the plate builder, while the view has the keyboard.
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea")) return;
    const want = toolForKey(e.key);
    if (!want || want === "clone" || !HERE.includes(want)) return;
    e.preventDefault();
    pickTool(tool === want ? null : want);
  };

  return (
    <div className="relative size-full" onKeyDown={keys}>
      <Stage
        bed={bed}
        placed={placed}
        trouble={trouble}
        advice={null}
        colour={colour}
        nameOf={() => upload.name}
        selected={selected}
        onPick={(picked) => setSelected(new Set(picked ? [picked] : []))}
        tool={tool}
        onTool={pickTool}
        onMove={(copyId, at) => setLayout((l) => moveTo(l, copyId, at))}
        onTurn={(copyId, rotation) => setLayout((l) => turn(l, { [copyId]: rotation }, models, bed))}
        onScale={(copyId, scale) => setLayout((l) => rescale(l, { [copyId]: scale }, models, bed))}
        compact
      />
      <div role="toolbar" aria-label="Model tools" className="px px-card absolute top-3 right-3 z-10 flex flex-col gap-0.5 p-1 [--px-d:3px] max-sm:top-2 max-sm:right-2">
        {SHOWN.map((t) =>
          t.tool === "mirror" ? (
            <MirrorButton key={t.tool} side="left" open={tool === "mirror"} onOpen={(open) => pickTool(open ? "mirror" : null)} why={null} onMirror={(axis) => copy && setLayout((l) => mirror(l, [copy], axis, models, bed))} />
          ) : (
            <BarButton key={t.tool} {...t} keys={t.shortcut} why={null} pressed={tool === t.tool} onClick={() => pickTool(tool === t.tool ? null : t.tool)} />
          ),
        )}
      </div>
    </div>
  );
}
