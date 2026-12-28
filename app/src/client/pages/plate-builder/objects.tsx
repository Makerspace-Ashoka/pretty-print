import { AnimatePresence, motion } from "motion/react";
import { Popover } from "radix-ui";
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";

import { Badge } from "@client/ui/badge";
import { Button, IconButton } from "@client/ui/button";
import { useContextMenu, type MenuEntry, type MenuProps } from "@client/ui/context-menu";
import { Reasons, SlotHeading } from "@client/ui/filament-slots";
import { PartThumb, type Thumbable } from "@client/ui/part-thumb";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Swatch } from "@client/ui/select";
import type { PartPieces } from "@shared/api";
import { formatSize } from "@shared/format";

export type ObjectRow = {
  id: string;
  /** The part's file name. */
  name: string;
  /** "J-7K3QX-2" */
  partCode: string;
  /** Copy number within the part. */
  n: number;
  /** How many copies the print asked for. */
  wanted: number;
  /** The filament it prints in (on a one-colour plate, the one the print asked for). */
  material: string;
  colourName: string;
  colourHex: string;
  thumb: Thumbable;
  /** The file's separate pieces, once known; only a file of two or more gets a list of them. */
  pieces?: PartPieces | null;
  /** The filament box it prints in (from 1). */
  slot: number;
  /** How many print settings it has of its own. */
  changed: number;
};

/** A filament box, as the colour menu of a row lists it. */
export type RowBox = { slot: number; material: string; colourName: string; colourHex: string; colours?: readonly string[] | null; empty: boolean };

type How = "only" | "toggle" | "range";

/** "bracket_left_v3.stl" without its ending: the list has no room for what every file has. */
export const cleanName = (name: string) => name.replace(/\.(stl|3mf|step|stp)$/i, "") || name;

/** How many letters at the end of a name always show: copy numbers and versions live there. */
const TAIL = 10;

/**
 * A long name cut in the middle, not at the end: the start gives way and the
 * last letters always show ("Monitor arm hook… left v3"). Hover for the whole.
 */
export function MiddleName({ name, className = "" }: { name: string; className?: string }) {
  if (name.length <= TAIL + 4) return <span className={`block truncate ${className}`}>{name}</span>;
  return (
    <span className={`flex min-w-0 ${className}`}>
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">{name.slice(0, -TAIL)}</span>
      <span className="flex-none whitespace-pre">{name.slice(-TAIL)}</span>
    </span>
  );
}

/**
 * Every copy on this plate, one row each. Click picks one; cmd or ctrl adds
 * or takes one away; shift picks everything from the last one clicked. A row that cannot print says why, in words.
 * Each row ends in a bin that takes that one object off. A file of several pieces lists them under its row.
 */
export function ObjectList({
  rows,
  selected,
  problems,
  onPick,
  onRemove,
  onSplit,
  splitOff,
  draw,
  menuFor,
  boxes = [],
  boxWhy,
  onBox,
}: {
  rows: ObjectRow[];
  selected: ReadonlySet<string>;
  /** Why a copy cannot print, in a word or two ("Touching"), by copy id. */
  problems: ReadonlyMap<string, string>;
  onPick: (id: string, how: How) => void;
  /** Take this one object off the plate. */
  onRemove?: (id: string) => void;
  /** Split this object into one object per piece. */
  onSplit?: (id: string) => void;
  /** Why Split to objects is off right now, if it is. */
  splitOff?: string | null;
  draw?: (thumb: Thumbable) => void;
  /** The right-click menu for these copies. */
  menuFor?: (ids: string[]) => MenuEntry[];
  /** The plate's filament boxes, slot 1 first: what a row's colour circle offers. */
  boxes?: readonly RowBox[];
  /** Why a copy can't print in a box, or null. */
  boxWhy?: (id: string, slot: number) => string | null;
  /** Print this one copy in a box. Missing: the circles only show the colour. */
  onBox?: (id: string, slot: number) => void;
}) {
  // Picked on the bed: bring its row into view.
  const list = useRef<HTMLUListElement>(null);
  const last = [...selected].at(-1);
  useEffect(() => {
    if (last) list.current?.querySelector(`[data-copy="${CSS.escape(last)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [last]);

  return (
    <ul ref={list} aria-label="Objects on this plate" className="m-0 flex list-none flex-col p-0">
      <AnimatePresence initial={false}>
        {rows.map((row) => (
          <Row
            key={row.id}
            row={row}
            selected={selected}
            bad={problems.get(row.id)}
            onPick={onPick}
            onRemove={onRemove}
            onSplit={onSplit}
            splitOff={splitOff}
            draw={draw}
            menuFor={menuFor}
            boxes={boxes}
            boxWhy={boxWhy}
            onBox={onBox}
          />
        ))}
      </AnimatePresence>
    </ul>
  );
}

function Row({
  row,
  selected,
  bad,
  onPick,
  onRemove,
  onSplit,
  splitOff,
  draw,
  menuFor,
  boxes = [],
  boxWhy,
  onBox,
}: {
  row: ObjectRow;
  selected: ReadonlySet<string>;
  bad: string | undefined;
  onPick: (id: string, how: How) => void;
  onRemove?: (id: string) => void;
  onSplit?: (id: string) => void;
  splitOff?: string | null;
  draw?: (thumb: Thumbable) => void;
  menuFor?: (ids: string[]) => MenuEntry[];
  boxes?: readonly RowBox[];
  boxWhy?: (id: string, slot: number) => string | null;
  onBox?: (id: string, slot: number) => void;
}) {
  const on = selected.has(row.id);
  const name = cleanName(row.name);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const pieces = row.pieces && row.pieces.pieces.length + row.pieces.more >= 2 ? row.pieces : null;
  // Right-clicked: this copy, or everything picked if it is one of them. A copy not picked yet gets picked.
  const menu = useContextMenu(() => (menuFor ? menuFor(on ? [...selected] : [row.id]) : []), {
    label: `${name}, copy ${row.n}`,
    off: !menuFor,
    onOpen: () => !on && onPick(row.id, "only"),
  });

  return (
    <motion.li
      data-copy={row.id}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: 0.18, ease: [0.3, 0.7, 0.4, 1] }}
      className="overflow-hidden border-b border-rule last:border-b-0"
    >
      <div
        {...menu}
        className={`relative flex items-center gap-2 py-2 pl-3 pr-1.5 transition-colors ${
          bad ? (on ? "bg-back-wash" : "bg-back-wash/60 hover:bg-back-wash") : on ? "bg-link-wash" : "hover:bg-well"
        }`}
      >
        {/* The whole row picks; the controls on it sit above this button. */}
        <button
          type="button"
          aria-pressed={on}
          aria-label={`${name}, ${row.partCode} copy ${row.n}`}
          title={row.name}
          onClick={(e: MouseEvent) => onPick(row.id, e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "only")}
          className="absolute inset-0 z-0 focus-visible:outline-offset-[-3px]"
        />
        {on && <span aria-hidden className={`pointer-events-none absolute inset-y-0 left-0 w-[3px] ${bad ? "bg-back" : "bg-link"}`} />}
        {/* What flies into the buddy's bin when it goes: its picture and its name. */}
        <span data-ghost className="pointer-events-none relative flex min-w-0 flex-1 items-center gap-3">
          <PartThumb part={row.thumb} size={40} draw={draw} className={on ? "bg-card" : ""} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <MiddleName name={name} className={`min-w-0 text-[0.9rem] font-semibold ${bad ? "text-back-deep" : "text-text"}`} />
              {row.changed > 0 && (
                <span
                  data-ghost-skip
                  title={`${row.changed} print setting${row.changed === 1 ? "" : "s"} of its own`}
                  className="flex-none rounded-full bg-flame-wash px-1.5 text-[0.66rem] font-bold uppercase leading-[1.5] tracking-[0.05em] text-flame-deep"
                >
                  Own
                </span>
              )}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-[0.78rem] text-quiet">
              <span className="min-w-0 truncate">
                {row.colourName} {row.material}
              </span>
              <span aria-hidden>·</span>
              <span className="tnum min-w-0 truncate">{row.wanted === 1 ? "1 copy wanted" : `${row.wanted} copies wanted`}</span>
              {pieces && (
                <>
                  <span aria-hidden data-ghost-skip>·</span>
                  <button
                    type="button"
                    data-ghost-skip
                    aria-expanded={open}
                    aria-controls={open ? listId : undefined}
                    onClick={() => setOpen((v) => !v)}
                    title={open ? "Hide its pieces" : "Show the pieces in this file"}
                    className="pointer-events-auto -my-0.5 inline-flex flex-none items-center gap-0.5 rounded-[6px_3px_5px_4px/4px_5px_3px_6px] px-1 py-0.5 font-semibold text-text transition-colors hover:bg-text/[0.07]"
                  >
                    <span className="tnum whitespace-nowrap">{pieces.pieces.length + pieces.more} pieces</span>
                    <PixelIcon name="down" size={10} className={`transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
                  </button>
                </>
              )}
            </span>
          </span>
        </span>
        <ColourDot name={`${name}, copy ${row.n}`} row={row} boxes={boxes} why={boxWhy && ((slot) => boxWhy(row.id, slot))} onPick={onBox && ((slot) => onBox(row.id, slot))} />
        {bad ? (
          <span className="pointer-events-none relative">
            <Badge tone="back" size="s">
              {bad}
            </Badge>
          </span>
        ) : (
          on && <PixelIcon name="check" size={12} label="Picked" className="pointer-events-none relative text-link" />
        )}
        {onRemove && (
          <IconButton
            icon="trash"
            size="s"
            label={`Remove ${name}, copy ${row.n}`}
            onClick={() => onRemove(row.id)}
            className="relative z-[1] size-7! flex-none text-back! hover:bg-back-wash! active:bg-back-wash!"
          />
        )}
      </div>
      <AnimatePresence initial={false}>
        {pieces && open && (
          <motion.div
            id={listId}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="overflow-hidden"
          >
            <Pieces pieces={pieces} menu={menu} onSplit={onSplit && (() => onSplit(row.id))} splitOff={splitOff} />
          </motion.div>
        )}
      </AnimatePresence>
    </motion.li>
  );
}

/** The colour a copy prints in, as a circle. A click lists the plate's filament boxes, to print it in another. */
function ColourDot({ name, row, boxes, why, onPick }: { name: string; row: ObjectRow; boxes: readonly RowBox[]; why?: (slot: number) => string | null; onPick?: (slot: number) => void }) {
  const [open, setOpen] = useState(false);
  const now = boxes.find((b) => b.slot === row.slot && !b.empty);
  const fill = now?.colours?.length ? now.colours : (now?.colourHex ?? row.colourHex);
  const said = now ? `Prints in ${now.slot}: ${now.colourName} ${now.material}` : `${row.colourName} ${row.material}`;
  if (!onPick || boxes.length === 0) {
    return (
      <span title={said} className="relative grid size-7 flex-none place-items-center">
        <Swatch hex={fill} size={16} />
      </span>
    );
  }
  const list = open ? boxes.map((b) => ({ ...b, why: b.empty ? "Pick a filament for this box first." : b.slot === row.slot ? null : (why?.(b.slot) ?? null) })) : [];
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`Filament for ${name}. ${said}`}
          title={`${said}. Click to change.`}
          className="relative z-[1] grid size-7 flex-none cursor-pointer place-items-center rounded-full outline-none transition-colors hover:bg-text/[0.08] focus-visible:outline-3 focus-visible:outline-link data-[state=open]:bg-text/[0.08]"
        >
          <Swatch hex={fill} size={16} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label={`Filament for ${name}`}
          className="px px-card z-[60] flex w-[min(92vw,16rem)] flex-col gap-2 p-2.5 outline-none [--px-c:var(--color-ink)] [--px-d:4px] [--px-dc:var(--color-ink)] motion-safe:animate-[px-rise_140ms_ease-out]"
        >
          <SlotHeading>Print it in</SlotHeading>
          <div role="radiogroup" aria-label="Filaments" className="flex flex-col gap-0.5">
            {list.map((b) => {
              const on = b.slot === row.slot;
              return (
                <button
                  key={b.slot}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-disabled={Boolean(b.why) || undefined}
                  title={b.why ?? undefined}
                  onClick={() => {
                    if (b.why) return;
                    onPick(b.slot);
                    setOpen(false);
                  }}
                  className={`flex min-w-0 items-center gap-2 rounded-[7px_3px_6px_4px/4px_6px_3px_7px] px-2 py-1.5 text-left text-[0.86rem] outline-none transition-colors focus-visible:outline-3 focus-visible:outline-link ${
                    b.why ? "cursor-not-allowed text-faint" : on ? "cursor-pointer bg-link-wash font-semibold text-link" : "cursor-pointer hover:bg-text/[0.06]"
                  }`}
                >
                  <span className="tnum w-4 flex-none text-center text-[0.78rem] font-bold">{b.slot}</span>
                  {b.empty ? <span aria-hidden className="size-4 flex-none rounded-full border-[1.5px] border-dashed border-faint" /> : <span className={`flex-none ${b.why ? "opacity-45" : ""}`}><Swatch hex={b.colours?.length ? b.colours : b.colourHex} size={16} /></span>}
                  <span className="min-w-0 flex-1 truncate">{b.empty ? "Empty" : `${b.colourName} ${b.material}`}</span>
                  {on && <PixelIcon name="check" size={11} className="flex-none" />}
                </button>
              );
            })}
          </div>
          <Reasons reasons={[...new Set(list.flatMap((b) => (b.why && !b.empty ? [b.why] : [])))]} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Splitting is refused past this many pieces; the server says the same. */
const MAX_SPLIT = 50;

/** The pieces in one file, under its row: names and sizes, then the way to make each its own object. */
function Pieces({ pieces, menu, onSplit, splitOff }: { pieces: PartPieces; menu: MenuProps; onSplit?: () => void; splitOff?: string | null }) {
  const count = pieces.pieces.length + pieces.more;
  const why = splitOff ?? (count > MAX_SPLIT ? `It has more than ${MAX_SPLIT} pieces, too many to split.` : null);
  return (
    <div {...menu} className="border-t border-dashed border-rule bg-well/60 pb-1.5 pl-[3.6rem] pr-3 pt-1">
      <ul aria-label="Pieces in this file" className="m-0 list-none p-0">
        {pieces.pieces.map((piece, i) => (
          <li key={i} className="flex items-center gap-2 py-[3px] text-[0.8rem]">
            <svg aria-hidden viewBox="0 0 14 14" className="-mt-1.5 h-[14px] w-[14px] flex-none text-quiet/60" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
              <path d="M2.5 0.5Q2 6 2.6 8.6Q3.4 11 7 11.2Q9.8 11.3 12.5 11" />
            </svg>
            <span className="min-w-0 flex-1 text-text" title={piece.name}>
              <MiddleName name={piece.name} />
            </span>
            <span className="flex-none whitespace-nowrap font-mono text-[0.74rem] text-quiet">{formatSize(piece.size)}</span>
          </li>
        ))}
        {pieces.more > 0 && <li className="py-[3px] pl-[22px] text-[0.78rem] text-quiet">and {pieces.more} more</li>}
      </ul>
      {onSplit && (
        <div className="mt-1 flex items-center gap-2">
          <Button kind="ghost" size="s" icon="split" disabled={Boolean(why)} title={why ?? "Make each piece an object of its own. Undo joins them again."} onClick={onSplit} className="-ml-2 disabled:bg-transparent! disabled:shadow-none! disabled:opacity-60">
            Split to objects
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * The rows of these copies that show in the list's scroll area (at most `max`), each as a loose copy of its
 * picture and name, where it stands on screen: for the buddy to catch in its bin. Rows scrolled out of
 * sight just go.
 */
export function rowGhosts(box: HTMLElement | null, ids: readonly string[], max = 6): Array<{ node: HTMLElement; rect: DOMRect }> {
  if (!box) return [];
  const area = box.getBoundingClientRect();
  const out: Array<{ node: HTMLElement; rect: DOMRect }> = [];
  for (const id of ids) {
    if (out.length >= max) break;
    const face = box.querySelector<HTMLElement>(`[data-copy="${CSS.escape(id)}"] [data-ghost]`);
    if (!face) continue;
    const rect = face.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom <= area.top || rect.top >= area.bottom) continue;
    const node = face.cloneNode(true) as HTMLElement;
    node.querySelectorAll("[data-ghost-skip]").forEach((el) => el.remove());
    node.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    node.removeAttribute("data-ghost");
    node.setAttribute("aria-hidden", "true");
    Object.assign(node.style, { width: `${rect.width}px`, height: `${rect.height}px`, boxSizing: "border-box", pointerEvents: "none", margin: "0" });
    out.push({ node, rect });
  }
  return out;
}
