import { motion } from "motion/react";
import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { RequestError, useMachineSettings, useMe, useSaveMachineSettings } from "@client/lib/api";
import { Button, IconButton } from "@client/ui/button";
import { SearchField, boxClass } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { Skeleton } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import type { PrinterView } from "@shared/api";
import {
  GCODE_MAX,
  GCODE_PLACEHOLDERS,
  GCODE_SCRIPTS,
  KLIPPER_START_GCODE,
  MACHINE_FIELDS,
  MACHINE_TABS,
  VALUE_MAX,
  bedFromArea,
  isLockedMachineKey,
  type BedShape,
  type MachineSettingsView,
  type MachineTab,
  type ZMoves,
} from "@shared/machine-settings";
import { diffOverrides, firstOf, isNumberText, nameOfKey, sameValue, topicOf, writeAll, type ProfileField } from "@shared/profile-fields";
import type { Overrides, ProfileValue } from "@shared/profiles";

import {
  bedProblems,
  bedText,
  changedTabs,
  firmwareHints,
  insertText,
  mmText,
  otherKeys,
  sameOverrides,
  saveInput,
  scriptOf,
  shapeOf,
  sizeProblem,
  valueProblem,
  writeBed,
  type BedKey,
  type BedText,
  type FirmwareHint,
} from "./machine-logic";
import { ChangedDot, FieldRow, Groups, groupsOf } from "./setting-fields";

/*
 * Printer settings: the slicer's Printer settings for this one printer (bed,
 * G-code, motion limits, retraction…) plus which part moves in Z. A stock
 * machine preset with the admin's changes over it, like a profile. Admins only.
 * Save closes the box without a toast: the page shows the new bed itself.
 */

const EMPTY: Overrides = {};
const LOCKED_WHY = "Fixed by the printer's preset";
const UNSET = "Slicer default";

const TAB_ICON: Record<MachineTab, IconName> = { Bed: "plate", "G-code": "file", Motion: "zap", Extruder: "nozzle", "All settings": "gear" };

/** Leave printable_area as the draft has it (the bed boxes are untouched or half typed). */
const KEEP = Symbol("keep");
function withBed(draft: Overrides, area: ProfileValue | undefined | typeof KEEP): Overrides {
  if (area === KEEP) return draft;
  const next = { ...draft };
  if (area === undefined) delete next.printable_area;
  else next.printable_area = area;
  return next;
}

const SubHeading = ({ children }: { children: ReactNode }) => <h4 className="m-0 text-[0.74rem] font-semibold uppercase tracking-[0.06em] text-faint">{children}</h4>;

/** The gear by E-stop and Sync now. Admins only. */
export function PrinterSettingsButton({ onOpen }: { onOpen: () => void }) {
  const admin = useMe().data?.role === "admin";
  if (!admin) return null;
  return <IconButton kind="plain" size="s" icon="gear" label="Printer settings" className="!size-9" onClick={onOpen} />;
}

/** The box. `opened` tells one opening from the next (a fresh draft each time); null when shut. */
export function PrinterSettings({ printer, opened, onClose }: { printer: PrinterView; opened: number | null; onClose: () => void }) {
  const admin = useMe().data?.role === "admin";
  // Kept while the box animates away.
  const last = useRef(opened);
  if (opened) last.current = opened;
  if (!admin || !last.current) return null;
  return <Settings key={last.current} printer={printer} open={opened !== null} onClose={onClose} />;
}

/** Short words for a failed load: a server without the endpoint says so plainly. */
const loadProblem = (error: Error) => (error instanceof RequestError && error.status === 404 ? "This server can't edit printer settings yet." : error.message);

function Settings({ printer, open, onClose }: { printer: PrinterView; open: boolean; onClose: () => void }) {
  const query = useMachineSettings(printer.code, open);
  const save = useSaveMachineSettings();
  const view = query.data;
  const stock = view?.stock ?? EMPTY;
  const saved = view?.overrides ?? EMPTY;

  // Null until the first edit: the saved changes, as the server has them.
  const [draftState, setDraftState] = useState<Overrides | null>(null);
  const [bedState, setBedState] = useState<BedText | null>(null);
  const [zChoice, setZChoice] = useState<ZMoves | null>(null);
  const [tab, setTab] = useState<MachineTab>("Bed");
  const [ask, setAsk] = useState<"discard" | "reset" | null>(null);

  const draft = draftState ?? saved;
  const zMoves = zChoice ?? view?.zMoves ?? printer.zMoves;
  const zStock = view?.zMovesStock ?? printer.zMoves;
  const valueOf = (key: string): ProfileValue | undefined => (key in draft ? draft[key] : stock[key]);

  const stockShape = bedFromArea(stock.printable_area);
  const shownShape = bedFromArea(valueOf("printable_area"));
  const bed = bedState ?? (shownShape ? bedText(shownShape) : null);
  const bedErrors = bedState ? bedProblems(bedState) : {};
  const shape = bed ? shapeOf(bed) : null;

  /** The draft with the bed boxes written back into printable_area. */
  const edited = withBed(draft, bedState && shape ? writeBed(stock.printable_area, shape) : KEEP);

  const changed = (key: string) => key in edited && !sameValue(edited[key], stock[key]);
  const set = (key: string, value: ProfileValue) => setDraftState((d) => ({ ...(d ?? saved), [key]: value }));
  const reset = (key: string) =>
    setDraftState((d) => {
      const next = { ...(d ?? saved) };
      delete next[key];
      return next;
    });

  const heightText = firstOf(valueOf("printable_height"));
  const heightError = "printable_height" in draft ? sizeProblem(heightText) : null;
  const zOffsetText = firstOf(valueOf("z_offset"));
  const zOffsetError = "z_offset" in draft && !isNumberText(zOffsetText) ? "A number, in mm." : null;
  const problems = [
    ...Object.values(bedErrors).map((p) => `Bed: ${p}`),
    heightError && `Max print height: ${heightError}`,
    zOffsetError && `Z offset: ${zOffsetError}`,
    ...Object.entries(edited)
      .filter(([k]) => changed(k) && k !== "printable_height" && k !== "z_offset" && k !== "printable_area")
      .map(([k, v]) => valueProblem(k, v)),
  ].filter((p): p is string => Boolean(p));

  const overrides = diffOverrides(stock, edited);
  const dirty = Boolean(view) && (!sameOverrides(overrides, diffOverrides(stock, saved)) || zMoves !== view!.zMoves);
  const tabsChanged = changedTabs(stock, edited, zMoves !== zStock);
  const anyChange = Object.keys(overrides).length > 0 || zMoves !== zStock;
  const saving = save.isPending;

  const requestClose = () => {
    if (saving) return;
    if (dirty) setAsk("discard");
    else onClose();
  };
  const doSave = () => {
    if (!view) return;
    save.mutate({ code: printer.code, input: saveInput(stock, edited, zMoves, view.zMovesStock) }, { onSuccess: onClose });
  };
  const resetAll = () => {
    setDraftState({});
    setBedState(null);
    setZChoice(zStock);
    setAsk(null);
  };

  const setBed = (key: BedKey, text: string) => bed && setBedState({ ...bed, [key]: text });
  const applyHint = (h: FirmwareHint) => {
    if (h.set.key === "height") set("printable_height", writeAll(stock.printable_height, h.set.text));
    else setBed(h.set.key, h.set.text);
  };
  const height = sizeProblem(heightText) ? null : Number(heightText);
  const hints = view ? firmwareHints(view.firmware, shape, height) : [];

  const body = !view ? (
    query.error ? (
      <p className="m-0 py-6 text-[0.92rem] font-semibold text-back-deep">{loadProblem(query.error)}</p>
    ) : (
      <div className="flex flex-col gap-2.5" aria-busy aria-label="Loading the printer's settings">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-10" />
        ))}
      </div>
    )
  ) : tab === "Bed" ? (
    <BedTab
      view={view}
      bed={bed}
      shape={shape}
      stockShape={stockShape}
      errors={bedErrors}
      onBed={setBed}
      onResetBed={(k) => stockShape && setBed(k, mmText(stockShape[k]))}
      height={{ text: heightText, error: heightError, changed: changed("printable_height"), stock: firstOf(stock.printable_height) }}
      onHeight={(t) => set("printable_height", writeAll(stock.printable_height, t))}
      onResetHeight={() => reset("printable_height")}
      zOffset={{ text: zOffsetText, error: zOffsetError, changed: changed("z_offset"), stock: firstOf(stock.z_offset) }}
      onZOffset={(t) => (t === "" && !("z_offset" in stock) ? reset("z_offset") : set("z_offset", writeAll(stock.z_offset, t)))}
      onResetZOffset={() => reset("z_offset")}
      zMoves={zMoves}
      onZMoves={setZChoice}
      hints={hints}
      onHint={applyHint}
    />
  ) : tab === "G-code" ? (
    <GcodeTab view={view} valueOf={valueOf} changed={changed} onSet={set} onReset={reset} />
  ) : tab === "All settings" ? (
    <OthersTab stock={stock} edited={edited} valueOf={valueOf} changed={changed} onSet={set} onReset={reset} />
  ) : (
    <CuratedTab tab={tab} stock={stock} draft={draft} valueOf={valueOf} changed={changed} onSet={set} onReset={reset} />
  );

  return (
    <Dialog
      open={open}
      onClose={requestClose}
      width="60rem"
      top
      title={
        <span className="block">
          <span className="mb-0.5 block font-sans text-[0.86rem] font-medium leading-snug text-quiet">{printer.name}</span>
          Printer settings
        </span>
      }
      footer={
        <>
          <Button kind="ghost" icon="undo" onClick={() => setAsk("reset")} disabled={!view || !anyChange || saving} className="mr-auto">
            Reset all
          </Button>
          <Button onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button kind="main" icon="check" disabled={!view || !dirty || problems.length > 0} busy={saving && "Saving"} title={problems[0]} onClick={doSave}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {save.error && <SaveError error={save.error} />}
        {view && (
          <p className="m-0 text-[0.86rem] leading-snug text-quiet">
            Changes to the {view.preset} preset, for this printer only. Every slice for it uses them.
          </p>
        )}
        <div className="md:hidden">
          <Tabs
            size="s"
            scroll
            label="Printer settings"
            value={tab}
            onChange={setTab}
            items={MACHINE_TABS.map((t) => ({ value: t, label: t, lead: tabsChanged.has(t) ? <ChangedDot /> : undefined }))}
          />
        </div>
        <div className="grid gap-5 md:grid-cols-[10.5rem_minmax(0,1fr)]">
          <Rail value={tab} onChange={setTab} changed={tabsChanged} />
          <div role="tabpanel" aria-label={tab} className="-mx-2 min-h-[20rem] overflow-y-auto px-2 pb-1 pt-1 md:max-h-[min(64vh,38rem)]">
            {body}
          </div>
        </div>
      </div>
      <Ask
        open={ask === "discard"}
        title="Discard your changes?"
        body="What you changed here is not saved."
        keep="Keep editing"
        yes="Discard"
        onKeep={() => setAsk(null)}
        onYes={() => {
          setAsk(null);
          onClose();
        }}
      />
      <Ask
        open={ask === "reset"}
        title="Reset every setting?"
        body="Every tab goes back to the preset's own values, and what moves in Z to the model's. Nothing is saved until you press Save."
        keep="Keep them"
        yes="Reset all"
        onKeep={() => setAsk(null)}
        onYes={resetAll}
      />
    </Dialog>
  );
}

/** The server said no: its short sentence at the top of the box. */
function SaveError({ error }: { error: Error }) {
  const fields = error instanceof RequestError ? Object.entries(error.fields).slice(0, 3) : [];
  return (
    <div role="alert" className="px flex items-start gap-2.5 bg-back-wash px-3.5 py-2.5 text-back-deep [--px-c:color-mix(in_srgb,var(--color-back)_30%,var(--color-back-wash))]">
      <PixelIcon name="warning" size={16} className="mt-0.5 flex-none" />
      <div className="min-w-0 text-[0.9rem] font-semibold leading-snug">
        {error.message}
        {fields.map(([k, v]) => (
          <span key={k} className="block font-normal">
            {nameOfKey(k.split(".").pop() ?? k)}: {v}
          </span>
        ))}
      </div>
    </div>
  );
}

function Ask({ open, title, body, keep, yes, onKeep, onYes }: { open: boolean; title: string; body: string; keep: string; yes: string; onKeep: () => void; onYes: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onKeep}
      title={title}
      footer={
        <>
          <Button onClick={onKeep} autoFocus>
            {keep}
          </Button>
          <Button kind="danger" icon="undo" onClick={onYes}>
            {yes}
          </Button>
        </>
      }
    >
      <p className="m-0 text-[0.95rem] leading-snug text-quiet">{body}</p>
    </Dialog>
  );
}

/** The tabs down the left on a wide screen: a marker sticker on the one that is on, a dot on any with changes. */
function Rail({ value, onChange, changed }: { value: MachineTab; onChange: (t: MachineTab) => void; changed: Set<MachineTab> }) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = MACHINE_TABS.indexOf(value);
    const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? MACHINE_TABS.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = MACHINE_TABS[(to + MACHINE_TABS.length) % MACHINE_TABS.length]!;
    onChange(next);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };
  return (
    <div ref={list} role="tablist" aria-label="Printer settings" aria-orientation="vertical" onKeyDown={keys} className="flex flex-col gap-1 self-start max-md:hidden">
      {MACHINE_TABS.map((t) => {
        const on = t === value;
        return (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t)}
            className={`relative flex h-10 items-center gap-2.5 px-3 text-left text-[0.92rem] font-semibold transition-colors ${on ? "text-on-marker" : "swipe text-quiet [--swipe:var(--ui-swipe-soft)] hover:text-text"}`}
          >
            {on && <motion.span layoutId={`rail-${id}`} className="px absolute inset-[2px] -rotate-1 bg-flame [--px-c:var(--color-ink)] [--px-d:2px] [--px-dc:var(--color-ink)] [--px-r:7px]" transition={{ type: "spring", stiffness: 520, damping: 34 }} />}
            <PixelIcon name={TAB_ICON[t]} size={16} className="relative flex-none" />
            <span className="relative min-w-0 flex-1 truncate">{t}</span>
            {changed.has(t) && <ChangedDot className="relative" />}
            {changed.has(t) && <span className="sr-only">, changed</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ---------- Bed ---------- */

/** A number in mm: its label (with a dot once changed), the box with "mm" in it, ↺ back to stock, and what is wrong. */
function MmField({
  label,
  value,
  onChange,
  error,
  changed,
  stock,
  onReset,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (t: string) => void;
  error?: string | null;
  changed: boolean;
  stock: string;
  onReset: () => void;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="flex items-center gap-1.5 text-[0.86rem] font-semibold text-text">
        {changed && <ChangedDot />}
        {label}
      </label>
      <div className="flex items-center gap-1">
        <div className={`${boxClass(Boolean(error))} flex h-10 min-w-0 flex-1 items-center pr-2.5`}>
          <input
            id={id}
            inputMode="decimal"
            autoComplete="off"
            value={value}
            placeholder={placeholder}
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(e) => onChange(e.target.value)}
            className="tnum h-full w-full min-w-0 bg-transparent px-3 outline-none placeholder:text-faint"
          />
          <span aria-hidden className="text-[0.84rem] text-faint">
            mm
          </span>
        </div>
        {changed ? <IconButton size="s" icon="undo" label={stock ? `Back to ${stock} mm` : "Back to the slicer default"} onClick={onReset} /> : <span aria-hidden className="size-8 flex-none" />}
      </div>
      {error && (
        <p id={`${id}-error`} className="m-0 flex items-center gap-1.5 text-[0.84rem] font-medium text-back-deep">
          <PixelIcon name="warning" size={12} />
          {error}
        </p>
      )}
    </div>
  );
}

type Numberish = { text: string; error: string | null; changed: boolean; stock: string };

const Z_WORDS: Record<ZMoves, string> = {
  bed: "The bed rises and falls under the head. Z up raises the bed.",
  toolhead: "The bed stays at one height and the head climbs. Z up raises the head.",
};

function BedTab({
  view,
  bed,
  shape,
  stockShape,
  errors,
  onBed,
  onResetBed,
  height,
  onHeight,
  onResetHeight,
  zOffset,
  onZOffset,
  onResetZOffset,
  zMoves,
  onZMoves,
  hints,
  onHint,
}: {
  view: MachineSettingsView;
  bed: BedText | null;
  shape: BedShape | null;
  stockShape: BedShape | null;
  errors: Partial<Record<BedKey, string>>;
  onBed: (k: BedKey, t: string) => void;
  onResetBed: (k: BedKey) => void;
  height: Numberish;
  onHeight: (t: string) => void;
  onResetHeight: () => void;
  zOffset: Numberish;
  onZOffset: (t: string) => void;
  onResetZOffset: () => void;
  zMoves: ZMoves;
  onZMoves: (z: ZMoves) => void;
  hints: FirmwareHint[];
  onHint: (h: FirmwareHint) => void;
}) {
  const bedChanged = (k: BedKey) => Boolean(bed) && (!stockShape || !(Math.abs(Number(bed![k]) - stockShape[k]) < 0.005));
  const [originOpen, setOriginOpen] = useState(() => bedChanged("originX") || bedChanged("originY"));
  const originWrong = Boolean(errors.originX || errors.originY);
  // The last good shape keeps the drawing still while a box is half typed.
  const lastShape = useRef(shape);
  if (shape) lastShape.current = shape;
  const drawn = shape ?? lastShape.current;
  const bedField = (k: BedKey, label: string) =>
    bed && <MmField label={label} value={bed[k]} onChange={(t) => onBed(k, t)} error={errors[k]} changed={bedChanged(k)} stock={stockShape ? mmText(stockShape[k]) : ""} onReset={() => onResetBed(k)} />;

  return (
    <div className="flex flex-col gap-5">
      {hints.length > 0 && (
        <div className="flex flex-col gap-2">
          {hints.map((h) => (
            <div key={h.axis} role="note" className="px flex flex-wrap items-center gap-x-3 gap-y-2 bg-link-wash px-3.5 py-2.5 [--px-c:color-mix(in_srgb,var(--color-link)_30%,var(--color-link-wash))]">
              <PixelIcon name="info" size={16} className="flex-none text-link" />
              <span className="min-w-0 flex-1 basis-[12rem] text-[0.9rem] leading-snug">{h.message}</span>
              <Button size="s" onClick={() => onHint(h)}>
                {h.action}
              </Button>
            </div>
          ))}
        </div>
      )}

      <section aria-label="Size" className="flex flex-col gap-3">
        <SubHeading>Size</SubHeading>
        {bed ? (
          <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
            <div className="grid min-w-[15rem] flex-1 basis-[15rem] grid-cols-2 gap-x-3 gap-y-3.5 sm:max-w-[22rem]">
              {bedField("width", "Width")}
              {bedField("depth", "Depth")}
              <MmField label="Max print height" value={height.text} onChange={onHeight} error={height.error} changed={height.changed} stock={height.stock} onReset={onResetHeight} />
            </div>
            {drawn && <BedPicture shape={drawn} height={Number(height.text) || null} />}
          </div>
        ) : (
          <p className="m-0 text-[0.9rem] leading-snug text-quiet">The preset's bed is not a plain rectangle, so it is left as it is.</p>
        )}
        {bed && (
          <details open={originOpen || originWrong} onToggle={(e) => setOriginOpen(e.currentTarget.open)} className="group/origin">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-[0.86rem] font-semibold text-quiet outline-none hover:text-text focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-link [&::-webkit-details-marker]:hidden">
              <PixelIcon name="right" size={12} className="transition-transform group-open/origin:rotate-90" />
              Origin
              <span className="font-normal text-faint">where the bed's front-left corner is</span>
            </summary>
            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3.5 sm:max-w-[22rem]">
              {bedField("originX", "X")}
              {bedField("originY", "Y")}
            </div>
          </details>
        )}
      </section>

      <section aria-label="Nozzle" className="flex flex-col gap-3 border-t border-dashed border-rule pt-4">
        <SubHeading>Nozzle</SubHeading>
        <div className="grid grid-cols-2 gap-x-3 sm:max-w-[22rem]">
          <MmField label="Z offset" value={zOffset.text} onChange={onZOffset} error={zOffset.error} changed={zOffset.changed} stock={zOffset.stock} onReset={onResetZOffset} placeholder="0" />
        </div>
      </section>

      <section aria-label="What moves in Z" className="flex flex-col gap-2.5 border-t border-dashed border-rule pt-4">
        <SubHeading>What moves in Z</SubHeading>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            size="s"
            label="What moves in Z"
            value={zMoves}
            onChange={onZMoves}
            items={[
              { value: "bed", label: "Bed", lead: zMoves !== view.zMovesStock && zMoves === "bed" ? <ChangedDot /> : undefined },
              { value: "toolhead", label: "Toolhead", lead: zMoves !== view.zMovesStock && zMoves === "toolhead" ? <ChangedDot /> : undefined },
            ]}
          />
          {zMoves !== view.zMovesStock && <IconButton size="s" icon="undo" label={`Back to ${view.zMovesStock === "bed" ? "Bed" : "Toolhead"}, the model's own`} onClick={() => onZMoves(view.zMovesStock)} />}
        </div>
        <p className="m-0 text-[0.86rem] leading-snug text-quiet">{Z_WORDS[zMoves]} The jog arrows on this page follow it.</p>
      </section>
    </div>
  );
}

/** The bed from above, to scale, with its size under it. */
function BedPicture({ shape, height }: { shape: BedShape; height: number | null }) {
  const W = 168;
  const H = 128;
  const scale = Math.min(W / shape.width, H / shape.depth);
  const w = Math.max(6, shape.width * scale);
  const d = Math.max(6, shape.depth * scale);
  const x = (W - w) / 2 + 4;
  const y = (H - d) / 2 + 4;
  const grid = useId();
  return (
    <figure className="m-0 flex flex-none flex-col items-center gap-1.5">
      <svg width={W + 8} height={H + 8} viewBox={`0 0 ${W + 8} ${H + 8}`} role="img" aria-label={`The bed from above: ${mmText(shape.width)} by ${mmText(shape.depth)} mm`}>
        <defs>
          <pattern id={grid} width={10} height={10} patternUnits="userSpaceOnUse" x={x} y={y}>
            <circle cx={1} cy={1} r={0.9} className="fill-rule" />
          </pattern>
        </defs>
        <rect x={x + 3} y={y + 3} width={w} height={d} rx={5} className="fill-drop" />
        <rect x={x} y={y} width={w} height={d} rx={5} className="fill-card stroke-ink" strokeWidth={2} />
        <rect x={x} y={y} width={w} height={d} rx={5} fill={`url(#${grid})`} />
        <circle cx={x + 6} cy={y + d - 6} r={2.6} className="fill-flame stroke-ink" strokeWidth={1.2} />
      </svg>
      <figcaption className="tnum text-[0.82rem] text-quiet">
        {mmText(shape.width)} × {mmText(shape.depth)} mm{height ? `, ${mmText(height)} mm tall` : ""}
      </figcaption>
    </figure>
  );
}

/* ---------- G-code ---------- */

type Edit = {
  valueOf: (key: string) => ProfileValue | undefined;
  changed: (key: string) => boolean;
  onSet: (key: string, value: ProfileValue) => void;
  onReset: (key: string) => void;
};

function GcodeTab({ view, valueOf, changed, onSet, onReset }: Edit & { view: MachineSettingsView }) {
  const id = useId();
  const [key, setKey] = useState<string>(GCODE_SCRIPTS[0].key);
  const script = GCODE_SCRIPTS.find((s) => s.key === key) ?? GCODE_SCRIPTS[0];
  const area = useRef<HTMLTextAreaElement>(null);
  // Until the box has been clicked into, a placeholder goes at the end, not before the first line.
  const placed = useRef(false);
  const text = scriptOf(valueOf(key));
  const write = (t: string) => onSet(key, writeAll(view.stock[key], t));

  const insert = (piece: string) => {
    const el = area.current;
    const at = el && placed.current ? [el.selectionStart, el.selectionEnd] : [text.length, text.length];
    const next = insertText(text, at[0]!, at[1]!, piece, GCODE_MAX);
    if (!next) return;
    write(next.value);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.cursor, next.cursor);
    });
  };
  const klipper = view.klipper && key === "machine_start_gcode" && text.trim() !== KLIPPER_START_GCODE;

  return (
    <div className="flex flex-col gap-3">
      <Tabs
        size="s"
        scroll
        label="Script"
        value={key}
        onChange={(k) => {
          setKey(k);
          placed.current = false;
        }}
        items={GCODE_SCRIPTS.map((s) => ({ value: s.key, label: s.label, lead: changed(s.key) ? <ChangedDot /> : undefined }))}
      />

      {klipper && (
        <div className="px flex flex-wrap items-center gap-x-3 gap-y-2 bg-well px-3.5 py-2.5 [--px-c:var(--color-rule)]">
          <PixelIcon name="sparkle" size={16} className="flex-none text-link" />
          <span className="min-w-0 flex-1 basis-[12rem] text-[0.9rem] leading-snug" title={KLIPPER_START_GCODE}>
            Leave all heating to <span className="font-mono text-[0.84rem]">PRINT_START</span>
          </span>
          <Button size="s" onClick={() => write(KLIPPER_START_GCODE)}>
            <span>
              Use <span className="font-mono text-[0.8rem]">PRINT_START</span> only
            </span>
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <div className="flex min-h-8 items-center justify-between gap-3">
          <label htmlFor={id} className="flex items-center gap-1.5 text-[0.86rem] font-semibold text-text">
            {changed(key) && <ChangedDot />}
            {script.label} script
          </label>
          {changed(key) && (
            <Button size="s" kind="ghost" icon="undo" onClick={() => onReset(key)}>
              Back to stock
            </Button>
          )}
        </div>
        <textarea
          id={id}
          ref={area}
          rows={16}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          maxLength={GCODE_MAX}
          value={text}
          placeholder="Nothing runs here."
          onSelect={() => (placed.current = true)}
          onChange={(e) => write(e.target.value)}
          className={`${boxClass(false)} min-h-[10rem] resize-y px-3 py-2 font-mono text-[0.8rem] leading-[1.55]`}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <SubHeading>Put in at the cursor</SubHeading>
        <div className="flex flex-wrap gap-1.5">
          {GCODE_PLACEHOLDERS.map((p) => (
            <button
              key={p.text}
              type="button"
              title={p.text}
              aria-label={`Put in ${p.label}: ${p.text}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(p.text)}
              className="px inline-flex h-7 cursor-pointer items-center gap-1 bg-card px-2 text-[0.8rem] font-medium text-text [--px-c:var(--color-rule)] [--px-r:6px] hover:bg-flame-wash"
            >
              <PixelIcon name="plus" size={10} className="text-faint" />
              {p.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------- Motion, Extruder ---------- */

function CuratedTab({ tab, stock, draft, valueOf, changed, onSet, onReset }: Edit & { tab: MachineTab; stock: Overrides; draft: Overrides }) {
  const fields = MACHINE_FIELDS.filter((f) => f.tab === tab);
  // The slicer keeps machine limits as [normal, silent].
  const silent = tab === "Motion" && fields.some((f) => Array.isArray(stock[f.key]) && stock[f.key]!.length === 2);
  return (
    <div className="flex flex-col gap-3">
      {silent && <p className="m-0 text-[0.84rem] leading-snug text-quiet">Two boxes are normal mode, then silent mode. One box sets both.</p>}
      <Groups
        groups={groupsOf(fields)}
        row={(f) => (
          <FieldRow
            key={f.key}
            field={f}
            value={valueOf(f.key)}
            inherited={stock[f.key]}
            edited={f.key in draft}
            changed={changed(f.key)}
            onSet={(v) => onSet(f.key, v)}
            onReset={() => onReset(f.key)}
            unset={UNSET}
            dot
            maxLength={VALUE_MAX}
            splitWords={silent && f.key.startsWith("machine_max_") ? SILENT : undefined}
          />
        )}
      />
    </div>
  );
}

const SILENT = ["normal", "silent"] as const;

/* ---------- All settings ---------- */

function OthersTab({ stock, edited, valueOf, changed, onSet, onReset }: Edit & { stock: Overrides; edited: Overrides }) {
  const [query, setQuery] = useState("");
  const keys = useMemo(() => otherKeys(stock, edited), [stock, edited]);
  const q = query.trim().toLowerCase();
  const fields = keys
    .filter((k) => !q || k.toLowerCase().includes(q) || nameOfKey(k).toLowerCase().includes(q))
    .map((key): ProfileField => ({ key, label: nameOfKey(key), tab: "All settings", group: topicOf(key), kind: "text" }));
  return (
    <div className="flex flex-col gap-3">
      <SearchField value={query} onChange={setQuery} placeholder="Search a setting" label="Search a setting" />
      <p className="m-0 text-[0.84rem] leading-snug text-quiet">Every other setting the preset has, by topic. The slicer's own name is under each. Most never need changing.</p>
      {fields.length === 0 ? (
        <p className="m-0 py-6 text-center text-[0.9rem] text-quiet">{q ? `No setting matches “${query.trim()}”.` : "The preset has no other settings."}</p>
      ) : (
        <Groups
          groups={groupsOf(fields).map((g) => ({ ...g, wide: true }))}
          row={(f) => (
            <FieldRow
              key={f.key}
              field={f}
              value={valueOf(f.key)}
              inherited={stock[f.key]}
              edited={f.key in edited}
              changed={changed(f.key)}
              onSet={(v) => onSet(f.key, v)}
              onReset={() => onReset(f.key)}
              locked={isLockedMachineKey(f.key) ? LOCKED_WHY : undefined}
              dot
              maxLength={VALUE_MAX}
            />
          )}
        />
      )}
    </div>
  );
}
