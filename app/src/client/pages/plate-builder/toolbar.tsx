import { Popover } from "radix-ui";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "@client/ui/button";
import { Checkbox } from "@client/ui/checkbox";
import { NumberField } from "@client/ui/fields";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";

import { CLONE, REMOVE, TOOLS, toolInfo, type Tool } from "./tools";

/*
 * The bar along the top of the bed. The object tools are always here; they
 * are greyed out (and say why) until the right objects are picked. Picking a
 * tool presses it in; Escape or the same button lets go.
 */

/* Every button says what it is: the name sits under the icon while the bar is narrow, and beside it once there is room. */
const BUTTON =
  "wiggle-on-hover inline-flex min-h-10 min-w-12 select-none flex-col items-center justify-center gap-0.5 rounded-[9px_4px_8px_5px/5px_8px_4px_9px] px-2 py-1 text-[0.7rem] font-semibold leading-none text-text transition-colors @2xl:flex-row @2xl:gap-1.5 @2xl:px-3 @2xl:text-[0.88rem]";
const NAME = "whitespace-nowrap";
const ON = "bg-flame-wash shadow-[inset_0_-3px_0_var(--color-flame)]";
// Clearly faded until an object is picked; the line under the bar says why.
const OFF = "cursor-not-allowed text-faint opacity-45";

/** One button of the bar. `why` is set while it can't be used, and shows as its tooltip. */
export function BarButton({
  icon,
  label,
  keys,
  hint,
  why,
  pressed,
  danger,
  onClick,
}: {
  icon: IconName;
  label: string;
  keys: string;
  hint: string;
  why: string | null;
  pressed?: boolean;
  danger?: boolean;
  onClick: () => void;
}) {
  const title = why ? `${label}: ${why}` : `${label} (${keys}). ${hint}`;
  return (
    <button
      type="button"
      title={title}
      aria-label={`${label}, ${keys}`}
      aria-disabled={Boolean(why) || undefined}
      aria-pressed={pressed}
      onClick={() => !why && onClick()}
      className={`${BUTTON} ${why ? OFF : danger ? "text-back-deep hover:bg-back-wash" : "hover:bg-text/[0.06] active:bg-text/[0.1]"} ${pressed ? ON : ""}`}
    >
      <PixelIcon name={icon} size={20} className="wiggle" />
      <span className={NAME}>{label}</span>
    </button>
  );
}

const MIRRORS = [
  { axis: 0, icon: "mirror", label: "Left to right" },
  { axis: 1, icon: "mirror-back", label: "Front to back" },
  { axis: 2, icon: "mirror-up", label: "Top to bottom" },
] as const satisfies readonly { axis: 0 | 1 | 2; icon: IconName; label: string }[];

/**
 * Mirror: its button, and a little box of three ways to flip the object, as it
 * stands on the bed. The box stays open, so the same symbol flips it back; a
 * click anywhere else, Escape or the button puts it away.
 */
export function MirrorButton({ open, onOpen, why, side = "bottom", onMirror }: { open: boolean; onOpen: (open: boolean) => void; why: string | null; side?: "bottom" | "left"; onMirror: (axis: 0 | 1 | 2) => void }) {
  const info = toolInfo("mirror");
  const button = useRef<HTMLSpanElement>(null);
  return (
    <Popover.Root open={open && !why} onOpenChange={onOpen}>
      <Popover.Anchor asChild>
        <span ref={button} className="inline-flex flex-col">
          <BarButton {...info} keys={info.shortcut} why={why} pressed={open} onClick={() => onOpen(!open)} />
        </span>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          side={side}
          sideOffset={6}
          collisionPadding={12}
          aria-label="Mirror"
          // The button closes it by itself, and the right-click menu that opened it hands the focus back as it goes.
          onPointerDownOutside={(e) => button.current?.contains(e.target as Node) && e.preventDefault()}
          onFocusOutside={(e) => e.preventDefault()}
          className="px px-card z-[55] flex gap-1 p-1.5 [--px-c:var(--color-ink)] [--px-d:4px] [--px-dc:var(--color-ink)] motion-safe:animate-[px-rise_140ms_ease-out]"
        >
          {MIRRORS.map((m) => (
            <button
              key={m.axis}
              type="button"
              title={`Mirror ${m.label.toLowerCase()}`}
              onClick={() => onMirror(m.axis)}
              className="wiggle-on-hover flex min-w-[5.4rem] flex-col items-center gap-1.5 rounded-[9px_4px_8px_5px/5px_8px_4px_9px] px-2 py-2.5 text-[0.74rem] font-semibold leading-none transition-colors hover:bg-text/[0.06] active:bg-flame-wash"
            >
              <PixelIcon name={m.icon} size={32} className="wiggle" />
              {m.label}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const Divider = () => <span aria-hidden className="mx-0.5 h-6 w-px bg-rule" />;

export type ArrangeBar = {
  /** Why it can't be used right now, if it can't. */
  off: string | null;
  /** The slicer whose arranger does it: "Bambu Studio" or "OrcaSlicer". */
  slicer: string;
  turn: boolean;
  onTurn: (on: boolean) => void;
  /** Space between objects, in mm. */
  spacing: number;
  onSpacing: (mm: number) => void;
  /** Resolves when the arranging is over. */
  run: () => Promise<void>;
};

export function Toolbar({
  count,
  tool,
  onTool,
  onMirror,
  cloneWhy,
  onClone,
  onRemove,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  arrange,
  orient,
  status,
  toolOff,
  below,
}: {
  /** Objects picked. */
  count: number;
  tool: Tool | null;
  onTool: (tool: Tool | null) => void;
  /** Flip the picked object across a plate axis: 0 left to right, 1 front to back, 2 top to bottom. */
  onMirror: (axis: 0 | 1 | 2) => void;
  /** Why Clone can't be used, once something is picked. */
  cloneWhy: string | null;
  onClone: () => void;
  onRemove: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  arrange: ArrangeBar;
  /** The slicer's Auto orient: on the picked objects, or everything. */
  orient: { off: string | null; slicer: string; run: () => void };
  /** The line under the buttons. */
  status: ReactNode;
  /** Why a tool can't be used on this printer (Paint colour needs several nozzles), whatever is picked. */
  toolOff?: (tool: Tool) => string | null;
  /** Under the buttons: the colours loaded on the printer. */
  below?: ReactNode;
}) {
  // The tools work on one object at a time.
  const toolWhy = count === 0 ? "Pick an object first" : count > 1 ? "Pick just one object" : null;
  const needOne = count === 0 ? "Pick an object first" : null;
  return (
    <div className="@container border-b border-rule">
      <div role="toolbar" aria-label="Object tools" className="flex flex-wrap items-center gap-x-1 gap-y-1 px-2 py-1.5 sm:px-3">
        {TOOLS.map((t) =>
          t.tool === "mirror" ? (
            <MirrorButton key={t.tool} open={tool === "mirror"} onOpen={(open) => onTool(open ? "mirror" : null)} why={toolOff?.(t.tool) ?? toolWhy} onMirror={onMirror} />
          ) : (
            <BarButton key={t.tool} {...t} keys={t.shortcut} why={toolOff?.(t.tool) ?? toolWhy} pressed={tool === t.tool} onClick={() => onTool(tool === t.tool ? null : t.tool)} />
          ),
        )}
        <Divider />
        <BarButton {...CLONE} keys={CLONE.shortcut} why={needOne ?? cloneWhy} onClick={onClone} />
        <BarButton {...REMOVE} keys={REMOVE.shortcut} why={needOne} danger onClick={onRemove} />
      </div>
      {below}
      <div className="flex items-center gap-x-1 border-t border-rule/60 px-2 py-1 sm:px-3">
        <p aria-live="polite" className="line-clamp-2 min-w-0 flex-1 px-1 text-[0.8rem] leading-snug text-quiet">
          {status}
        </p>
        <BarButton icon="undo" label="Undo" keys="Ctrl or ⌘ Z" hint="Step back" why={canUndo ? null : "Nothing to undo"} onClick={onUndo} />
        <BarButton icon="redo" label="Redo" keys="Shift Ctrl or ⌘ Z" hint="Step forward" why={canRedo ? null : "Nothing to redo"} onClick={onRedo} />
        <Divider />
        <BarButton
          icon="sparkle"
          label="Auto orient"
          keys="O"
          hint={`${orient.slicer} turns ${count ? "the picked objects" : "everything"} the way ${count === 1 ? "it prints" : "they print"} best`}
          why={orient.off}
          onClick={orient.run}
        />
        <ArrangeButton {...arrange} />
      </div>
    </div>
  );
}

/** Auto-arrange: a small box to say how, then the button that does it. */
function ArrangeButton({ off, slicer, turn, onTurn, spacing, onSpacing, run }: ArrangeBar) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await run();
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };
  return (
    <Popover.Root open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <Popover.Trigger asChild>
        <button
          type="button"
          title={off ? `Auto-arrange: ${off}` : "Auto-arrange (A). Lines everything up on the bed"}
          aria-disabled={Boolean(off) || undefined}
          onClick={(e) => off && e.preventDefault()}
          className={`${BUTTON} ${off ? OFF : "hover:bg-text/[0.06] active:bg-text/[0.1]"} ${open ? ON : ""}`}
        >
          <PixelIcon name="grip" size={20} className="wiggle" />
          <span className={NAME}>Auto-arrange</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        {!off && (
          <Popover.Content
            align="end"
            sideOffset={6}
            collisionPadding={12}
            aria-label="Auto-arrange"
            className="px px-card z-[55] w-[min(20rem,calc(100vw-1.5rem))] p-4 [--px-c:var(--color-ink)] [--px-d:4px] [--px-dc:var(--color-ink)] motion-safe:animate-[px-rise_140ms_ease-out]"
          >
            <h3 className="text-[1rem] font-bold">Auto-arrange</h3>
            <p className="mt-1 text-[0.86rem] leading-snug text-quiet">{slicer} fits everything on the bed, with the space you set between them.</p>
            <div className="mt-3">
              <NumberField compact label="Space between objects (mm)" value={spacing} min={0.1} max={40} step={0.5} decimals={1} onChange={onSpacing} hint="As close as 0.1 mm. Tree supports and a brim you turned on get more room by themselves." />
            </div>
            <div className="mt-3">
              <Checkbox checked={turn} onChange={onTurn} label="Turn objects to fit more" showLabel disabled={busy} />
              <p className="ml-7 mt-1 text-[0.8rem] leading-snug text-quiet">Objects may be spun flat on the bed. Ones you tipped stay tipped.</p>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              {busy && <span className="mr-auto text-[0.84rem] text-quiet">Fitting everything in…</span>}
              <Button size="m" kind="main" icon="grip" busy={busy && "Arranging"} onClick={go}>
                Arrange
              </Button>
            </div>
          </Popover.Content>
        )}
      </Popover.Portal>
    </Popover.Root>
  );
}
