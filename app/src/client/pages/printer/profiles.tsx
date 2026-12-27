import { AnimatePresence, motion } from "motion/react";
import { useId, useMemo, useState, type MouseEvent } from "react";

import { useFilaments, useMe, usePrinters } from "@client/lib/api";
import {
  useAddColour,
  useAddProfiles,
  useCreateProfile,
  useDuplicateProfile,
  usePatchProfile,
  usePrinterProfiles,
  useRemoveColour,
  useRemoveProfile,
  useStockPresets,
  useSyncProfiles,
} from "@client/lib/profiles";
import { Tag } from "@client/ui/badge";
import { Button, IconButton } from "@client/ui/button";
import { Checkbox } from "@client/ui/checkbox";
import { useMenu, type MenuEntry } from "@client/ui/context-menu";
import { anchorFor } from "@client/ui/context-menu-logic";
import { useReducedMotion } from "@client/ui/creature";
import { ColourPicker, type ColourValue } from "@client/ui/colour-picker";
import { SearchField, TextField } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { Select, Swatch } from "@client/ui/select";
import { Skeleton } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import { useToast } from "@client/ui/toast";
import type { PrinterView } from "@shared/api";
import { choosableFilament } from "@shared/filaments";
import { basedOnOther, presetLabels, presetName } from "@shared/preset-names";
import { isHexId } from "@shared/profile-colours";
import type { PrinterProfiles, ProfileColourView, ProfileGroupView, ProfileKind, ProfileView } from "@shared/profiles";

import { CalibrateDialog, type CalibrateTarget } from "./calibrate";
import { ALL_COLOURS, profileColourLook } from "./colours";
import { ProfileEditor, type EditTarget } from "./profile-editor";

const Heading = ({ children }: { children: string }) => <h3 className="m-0 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">{children}</h3>;

const WORDS: Record<ProfileKind, { title: string; one: string; add: string }> = {
  filament: { title: "Filament profiles", one: "filament profile", add: "Add filament profiles" },
  process: { title: "Process profiles", one: "process profile", add: "Add process profiles" },
};

type Confirm = { title: string; body: string; yes: string; run: () => Promise<unknown> };

/**
 * The printer's own filament and process profiles, under its drawing. Admins
 * only. Each profile is a stock preset plus changes; filament profiles have
 * colours with changes of their own. Printers synced together share a list.
 */
export function ProfileSections({ printer }: { printer: PrinterView }) {
  const me = useMe().data;
  const admin = me?.role === "admin";
  const profiles = usePrinterProfiles(printer.code, admin);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const edit = (profile: ProfileView, colour?: ProfileColourView) => setEditing({ profile, colour, opened: Date.now() });
  const removing = useRemoving(printer.code, setConfirm);

  if (!admin) return null;
  if (!profiles.data) {
    return (
      <div className="flex flex-col gap-3">
        {profiles.error ? (
          <div className="flex flex-col gap-2 border-t border-rule pt-4">
            <Heading>Filament profiles</Heading>
            <p className="m-0 text-[0.9rem] font-semibold text-back-deep">{profiles.error.message}</p>
          </div>
        ) : (
          <>
            <Skeleton className="h-[3.75rem]" />
            <Skeleton className="h-[3.75rem]" />
          </>
        )}
      </div>
    );
  }
  const data = profiles.data;
  return (
    <div className="flex flex-col gap-3">
      <KindSection kind="filament" printer={printer} data={data} onEdit={edit} onConfirm={setConfirm} />
      <KindSection kind="process" printer={printer} data={data} onEdit={edit} onConfirm={setConfirm} />
      <ProfileEditor
        code={printer.code}
        target={editing}
        onClose={() => setEditing(null)}
        onRemove={(profile, colour) => {
          setEditing(null);
          if (colour) removing.colour(profile, colour);
          else removing.profile(profile);
        }}
      />
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}

/** Removing a profile, or one of its colours: asked first, the same from the row's menu and from its settings box. */
function useRemoving(code: string, onConfirm: (c: Confirm) => void) {
  const toast = useToast();
  const remove = useRemoveProfile(code);
  const removeColour = useRemoveColour(code);
  return {
    profile: (profile: ProfileView) =>
      onConfirm({
        title: `Remove ${profile.name}?`,
        body: `New plates can't pick it any more${profile.colours.length ? `, and its ${profile.colours.length === 1 ? "colour goes" : `${profile.colours.length} colours go`} with it` : ""}.`,
        yes: "Remove",
        run: () => remove.mutateAsync(profile.id).then(() => toast.say(`${profile.name} removed.`)),
      }),
    colour: (profile: ProfileView, c: ProfileColourView) => {
      const name = profileColourLook(c).name;
      const drop = () => removeColour.mutateAsync(c.id).then(() => toast.say(`${name} removed from ${profile.name}.`));
      if (hasChanges(c.overrides)) onConfirm({ title: `Remove ${name}?`, body: `Its own settings go, and ${name} prints with ${profile.name}'s values.`, yes: "Remove", run: drop });
      else void drop().catch((e: unknown) => toast.oops(e));
    },
  };
}

function ConfirmDialog({ confirm, onClose }: { confirm: Confirm | null; onClose: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const yes = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      await confirm.run();
      onClose();
    } catch (e) {
      toast.oops(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={Boolean(confirm)}
      onClose={onClose}
      title={confirm?.title ?? ""}
      footer={
        <>
          <Button onClick={onClose} autoFocus>
            Keep it
          </Button>
          <Button kind="danger" icon="trash" busy={busy && "Removing"} onClick={() => void yes()}>
            {confirm?.yes ?? "Remove"}
          </Button>
        </>
      }
    >
      <p className="m-0 text-[0.95rem] leading-snug text-quiet">{confirm?.body}</p>
    </Dialog>
  );
}

/* ---------- one kind's section ---------- */

/** Each kind its own marker and wash, so the two folds are told apart at a glance: pink spools, sky-blue layers. */
const LOOK: Record<ProfileKind, { icon: IconName; card: string; ink: string }> = {
  filament: { icon: "spool", card: "bg-back-wash [--px-c:color-mix(in_srgb,var(--color-back)_45%,var(--color-back-wash))]", ink: "text-back-deep" },
  process: { icon: "layers", card: "bg-wait-wash [--px-c:color-mix(in_srgb,var(--color-wait)_60%,var(--color-wait-wash))]", ink: "text-wait-deep" },
};

const foldKey = (kind: ProfileKind) => `pp.printer.fold.${kind}`;

/** Open or shut, remembered per kind on this browser. Shut at first, unless there is nothing in it yet (so its hint is seen). */
function useFold(kind: ProfileKind, empty: boolean) {
  const [open, setOpen] = useState(() => {
    try {
      const saved = window.localStorage.getItem(foldKey(kind));
      if (saved === "1" || saved === "0") return saved === "1";
    } catch {
      // Storage refused (private mode): just not remembered.
    }
    return empty;
  });
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(foldKey(kind), next ? "1" : "0");
    } catch {
      // Not remembered, still toggled.
    }
  };
  return [open, toggle] as const;
}

const PREVIEW_DOTS = 6;

/** What a shut fold shows of its insides: a filament list's colours, or a process list's default. */
function Preview({ kind, list }: { kind: ProfileKind; list: ProfileView[] }) {
  if (list.length === 0) return <span className="text-[0.84rem] text-quiet">None added yet</span>;
  if (kind === "process") {
    const fallback = list.find((p) => p.isDefault);
    return (
      <span className="block truncate text-[0.84rem] text-quiet">
        {fallback ? (
          <>
            Default <span className="font-semibold text-text">{fallback.name}</span>
          </>
        ) : (
          "No default yet"
        )}
      </span>
    );
  }
  const seen = new Set<string>();
  const colours = list.flatMap((p) => p.colours).filter((c) => !seen.has(c.colourId) && Boolean(seen.add(c.colourId)));
  if (colours.length === 0) return <span className="text-[0.84rem] text-quiet">No colours yet</span>;
  const more = colours.length - PREVIEW_DOTS;
  return (
    <span className="flex items-center gap-1 pt-0.5" aria-label={`${colours.length} ${colours.length === 1 ? "colour" : "colours"}`}>
      {colours.slice(0, PREVIEW_DOTS).map((c) => (
        <Swatch key={c.id} hex={profileColourLook(c).swatch} size={14} />
      ))}
      {more > 0 && <span className="tnum ml-0.5 text-[0.78rem] font-semibold text-quiet">+{more}</span>}
    </span>
  );
}

function KindSection({
  kind,
  printer,
  data,
  onEdit,
  onConfirm,
}: {
  kind: ProfileKind;
  printer: PrinterView;
  data: PrinterProfiles;
  onEdit: (profile: ProfileView, colour?: ProfileColourView) => void;
  onConfirm: (c: Confirm) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [calibrating, setCalibrating] = useState<CalibrateTarget | null>(null);
  const calibrate = kind === "filament" ? (profileId: string | null) => setCalibrating({ profileId, opened: Date.now() }) : undefined;
  const list = kind === "filament" ? data.filaments : data.processes;
  const group = kind === "filament" ? data.filamentGroup : data.processGroup;
  const others = group.printers.filter((p) => p.code !== printer.code);
  const words = WORDS[kind];
  const look = LOOK[kind];
  const [open, toggle] = useFold(kind, list.length === 0);
  const reduced = useReducedMotion();
  const bodyId = useId();

  return (
    <section aria-label={words.title} className={`px flex flex-col ${look.card}`}>
      <div className="flex items-center gap-2 py-2.5 pl-3 pr-2">
        <h3 className="m-0 min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={toggle}
            className="flex w-full min-w-0 cursor-pointer items-center gap-3 text-left outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-link"
          >
            <span aria-hidden className={`px grid size-9 flex-none place-items-center bg-card [--px-c:var(--color-ink)] [--px-d:2px] [--px-dc:var(--color-ink)] [--px-r:8px] ${look.ink}`}>
              <PixelIcon name={look.icon} size={18} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-baseline gap-2">
                <span className="text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-text">{words.title}</span>
                <span className={`tnum text-[0.8rem] font-semibold ${look.ink}`}>{list.length}</span>
              </span>
              <Preview kind={kind} list={list} />
            </span>
            <PixelIcon name="down" size={14} className={`flex-none text-quiet transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
          </button>
        </h3>
        {/* Its own buttons do their own thing: never the fold's. */}
        <div className="flex flex-none items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <IconButton size="s" icon="link" label={`Sync ${words.title.toLowerCase()} with other printers`} onClick={() => setSyncing(true)} />
          {calibrate && <IconButton icon="nozzle" label="Calibrate" onClick={() => calibrate(null)} />}
          <IconButton icon="gear" label={words.add} onClick={() => setAdding(true)} />
        </div>
      </div>
      {others.length > 0 && <p className="m-0 -mt-1 pb-2.5 pl-[3.75rem] pr-3 text-[0.84rem] text-quiet">Shared with {others.map((p) => p.name).join(", ")}</p>}

      <div id={bodyId}>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div
              key="body"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={reduced ? { duration: 0 } : { duration: 0.22, ease: [0.3, 0.7, 0.4, 1] }}
              className="overflow-hidden"
            >
              <div className="flex flex-col gap-3 px-3 pb-3 pt-0.5">
                {list.length === 0 ? (
                  <p className="m-0 text-[0.9rem] leading-snug text-quiet">None added yet, so plates on this printer have no {words.one} to use. Pick some with the gear button above.</p>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {list.map((p) => (
                      <ProfileRow key={p.id} code={printer.code} profile={p} onEdit={onEdit} onConfirm={onConfirm} onCalibrate={calibrate} />
                    ))}
                  </ul>
                )}
                {kind === "process" && list.length === 1 && <p className="m-0 text-[0.84rem] leading-snug text-quiet">Add or duplicate a process profile to pick a different default.</p>}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <AddDialog kind={kind} code={printer.code} list={list} open={adding} onClose={() => setAdding(false)} />
      <SyncDialog kind={kind} printer={printer} group={group} open={syncing} onClose={() => setSyncing(false)} />
      {kind === "filament" && <CalibrateDialog printer={printer} data={data} target={calibrating} onClose={() => setCalibrating(null)} />}
    </section>
  );
}

const hasChanges = (o: Record<string, unknown>) => Object.keys(o).length > 0;

function ProfileRow({
  code,
  profile,
  onEdit,
  onConfirm,
  onCalibrate,
}: {
  code: string;
  profile: ProfileView;
  onEdit: (profile: ProfileView, colour?: ProfileColourView) => void;
  onConfirm: (c: Confirm) => void;
  /** Filament profiles: open the calibration box on this one. */
  onCalibrate?: (profileId: string) => void;
}) {
  const menu = useMenu();
  const toast = useToast();
  const duplicate = useDuplicateProfile(code);
  const patch = usePatchProfile(code);
  const removing = useRemoving(code, onConfirm);
  const addColour = useAddColour(code);
  const filament = profile.kind === "filament";

  const items = (): MenuEntry[] => [
    { label: "Edit settings", icon: "pencil", onSelect: () => onEdit(profile) },
    filament && onCalibrate && { label: "Calibrate", icon: "nozzle", onSelect: () => onCalibrate(profile.id) },
    {
      label: "Duplicate",
      icon: "clone",
      onSelect: () => duplicate.mutate({ id: profile.id }, { onSuccess: (made) => toast.say(`Made ${made.name}.`), onError: (e) => toast.oops(e) }),
    },
    // Always there for a process, greyed out with the reason, so it can be found.
    !filament && {
      label: "Make default",
      icon: "star",
      disabled: profile.isDefault ? "Already the default" : profile.hidden ? "Hidden. Show it in the slicer list first" : null,
      onSelect: () => patch.mutate({ id: profile.id, isDefault: true }, { onSuccess: () => toast.say(`New plates start on ${profile.name}.`), onError: (e) => toast.oops(e) }),
    },
    { kind: "separator" },
    { label: "Remove", icon: "trash", danger: true, onSelect: () => removing.profile(profile) },
  ];

  const colourItems = (c: ProfileColourView): MenuEntry[] => {
    const name = profileColourLook(c).name;
    return [
      { label: `Edit ${name} settings`, icon: "pencil", onSelect: () => onEdit(profile, c) },
      { label: `Remove ${name}`, icon: "trash", danger: true, onSelect: () => removing.colour(profile, c) },
    ];
  };

  const [custom, setCustom] = useState(false);
  const added = new Set(profile.colours.map((c) => c.colourId));
  const left = ALL_COLOURS.filter((c) => !added.has(c.id));
  // Custom colours other printers' profiles of this material have already: pick one instead of making it again.
  useFilaments();
  const shared = filament ? (choosableFilament(profile.filamentType?.trim().toUpperCase())?.colours ?? []).filter((c) => isHexId(c.id) && !added.has(c.id)) : [];
  // Adding only adds: the swatch appears, and a click on it opens its settings.
  const add = (colourId: string, name?: string | null, stops?: string[] | null) =>
    addColour.mutateAsync({ profileId: profile.id, colourId, name, stops }).then((made) => {
      toast.say(`Added ${profileColourLook(made).name} to ${profile.name}.`);
      return made;
    });
  const openMenu = (e: MouseEvent<HTMLButtonElement>) => menu.open(anchorFor(e.currentTarget.getBoundingClientRect()), items, { label: profile.name, from: e.currentTarget });

  return (
    <li {...menu.bind(items, { label: profile.name })} className="px flex flex-col gap-2 bg-card px-3 py-2.5 [--px-c:var(--color-rule)]">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => onEdit(profile)} className="min-w-0 cursor-pointer truncate text-left font-semibold hover:underline hover:underline-offset-2">
              {profile.name}
            </button>
            {profile.isDefault && <Tag tone="flame">Default</Tag>}
            {profile.hidden && <Tag>Hidden</Tag>}
          </div>
          {basedOnOther(profile) && <p className="m-0 mt-0.5 truncate text-[0.82rem] text-quiet">Based on {presetName(profile.base)}</p>}
        </div>
        <IconButton size="s" icon="dots" label={`More for ${profile.name}`} onClick={openMenu} />
      </div>
      {filament && (
        <div className="flex flex-wrap items-center gap-1.5">
          {profile.colours.map((c) => {
            const { swatch, name } = profileColourLook(c);
            return (
              <button
                key={c.id}
                type="button"
                {...menu.bind(() => colourItems(c), { label: `${profile.name} · ${name}` })}
                onClick={() => onEdit(profile, c)}
                title={`${name}${hasChanges(c.overrides) ? ", with its own settings" : ""}`}
                aria-label={`${name} settings`}
                className="relative grid size-8 cursor-pointer place-items-center rounded-[9px_4px_8px_5px/5px_8px_4px_9px] hover:bg-text/[0.06]"
              >
                <Swatch hex={swatch} size={18} />
                {hasChanges(c.overrides) && <span aria-hidden className="absolute right-0.5 top-0.5 size-2 rounded-full bg-flame shadow-[0_0_0_1.5px_var(--color-ink)]" />}
              </button>
            );
          })}
          <Select
            look="add"
            hideLabel
            label={`Add a colour to ${profile.name}`}
            value={null}
            disabled={addColour.isPending}
            onChange={(colourId) => {
              if (colourId === CUSTOM) return setCustom(true);
              const from = shared.find((c) => c.id === colourId);
              void add(colourId, from?.given ?? null, from?.stops ?? null).catch((e: unknown) => toast.oops(e));
            }}
            options={[
              ...left.map((c) => ({ value: c.id, label: c.name, lead: <Swatch hex={c.hex} /> })),
              ...shared.map((c) => ({ value: c.id, label: c.name, lead: <Swatch hex={c.stops && c.stops.length > 1 ? c.stops : c.hex} /> })),
              {
                value: CUSTOM,
                label: "Custom colour…",
                hint: "By hex code, or a gradient",
                lead: <span aria-hidden className="size-4 flex-none rounded-full bg-[conic-gradient(#e5383b,#ffd02e,#37b24d,#3b7dd8,#8e5bd0,#e5383b)] shadow-[0_0_0_1.5px_var(--color-ink)]" />,
              },
            ]}
          />
        </div>
      )}
      {filament && <CustomColourDialog open={custom} profile={profile} taken={added} busy={addColour.isPending} onAdd={add} onClose={() => setCustom(false)} />}
    </li>
  );
}

/** The "Custom colour…" entry that opens the hex form. Never a colour id: those are palette ids or "#RRGGBB". */
const CUSTOM = "custom";

/** The palette as places to start from in the picker. */
const PRESETS = ALL_COLOURS.map((c) => ({ hex: c.hex, label: c.name }));
const FIRST_PICK = "#3B7DD8";

/**
 * A colour of your own: one hex code, or a gradient of 2 to 4 (silk
 * dual-colour, rainbow), with an optional name: "#1A2B3C", "Galaxy Black".
 */
function CustomColourDialog({
  open,
  profile,
  taken,
  busy,
  onAdd,
  onClose,
}: {
  open: boolean;
  profile: ProfileView;
  taken: Set<string>;
  busy: boolean;
  onAdd: (colourId: string, name: string | null, stops: string[] | null) => Promise<unknown>;
  onClose: () => void;
}) {
  const toast = useToast();
  const [value, setValue] = useState<ColourValue>(FIRST_PICK);
  const [name, setName] = useState("");
  const stops = Array.isArray(value) ? value : null;
  const hex = typeof value === "string" ? value : value[0]!;
  const already = taken.has(hex);
  const error = already ? (stops ? `${profile.name} has a colour of ${hex} already, the first stop. Change that stop.` : `${profile.name} has this colour already.`) : null;
  const close = () => {
    if (busy) return;
    setValue(FIRST_PICK);
    setName("");
    onClose();
  };
  const save = () => {
    if (already) return;
    onAdd(hex, name.trim() || null, stops).then(close, (e: unknown) => toast.oops(e));
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Custom colour"
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button kind="main" icon="check" disabled={already} busy={busy && "Adding"} onClick={save}>
            Add colour
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="m-0 text-[0.9rem] leading-snug text-quiet">For a spool the palette has no colour for. A gradient is matched by its first stop.</p>
        <ColourPicker label="Custom colour" value={value} onChange={setValue} presets={PRESETS} allowGradient />
        {error && (
          <p className="m-0 flex items-center gap-1.5 text-[0.84rem] font-medium text-back-deep">
            <PixelIcon name="warning" size={12} />
            {error}
          </p>
        )}
        <TextField label="Name" optional value={name} onChange={(e) => setName(e.target.value)} placeholder={stops ? "Silk Rainbow" : "Galaxy Black"} maxLength={60} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/* ---------- adding from stock ---------- */

/** The Add box's first tab: what the printer has, and what is ticked to add. */
const SELECTED = "selected";

/**
 * Add and remove stock profiles: tick to add, untick to remove. The first tab lists what the printer has under
 * its own names, then the material tabs list every stock profile under its clean name (no "@…" ending). For
 * filaments, "New profile" makes one of its own: a name, the stock profile it starts from, and its material.
 */
function AddDialog({ kind, code, list, open, onClose }: { kind: ProfileKind; code: string; list: ProfileView[]; open: boolean; onClose: () => void }) {
  const stock = useStockPresets(code, open);
  const add = useAddProfiles(code);
  const remove = useRemoveProfile(code);
  const toast = useToast();
  const [query, setQuery] = useState("");
  /** Profiles the printer has, unticked: removed on Save. */
  const [dropping, setDropping] = useState<Set<string>>(() => new Set());
  const [tab, setTab] = useState(() => (list.length ? SELECTED : "all"));
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [creating, setCreating] = useState(false);
  const bases = new Set(list.map((p) => p.base));
  const onBase = (name: string) => list.filter((p) => p.base === name);

  const rows = useMemo(() => {
    if (!stock.data) return [];
    const labels = presetLabels(kind === "filament" ? stock.data.filaments.map((f) => f.name) : stock.data.processes.map((p) => p.name));
    const label = (name: string) => labels.get(name) ?? { name: presetName(name), ending: null };
    if (kind === "filament")
      return stock.data.filaments
        .map((f) => ({ name: f.name, ...pick(label(f.name)), mine: f.mine, group: f.filamentType ?? "Other", hint: f.filamentType ?? "" }))
        .sort((a, b) => a.label.localeCompare(b.label));
    return [...stock.data.processes]
      .sort((a, b) => Number(a.layerHeight ?? 99) - Number(b.layerHeight ?? 99) || a.name.localeCompare(b.name))
      .map((p) => ({ name: p.name, ...pick(label(p.name)), mine: p.mine, group: "", hint: p.layerHeight ? `${Number(p.layerHeight).toFixed(2)} mm layers` : "" }));
  }, [stock.data, kind]);
  // Every material present, "Other" (no type given) last.
  const materials = kind === "filament" ? [...new Set(rows.map((r) => r.group))].sort((a, b) => Number(a === "Other") - Number(b === "Other") || a.localeCompare(b)) : [];
  const q = query.trim().toLowerCase();
  const matches = (...words: Array<string | null | undefined>) => !q || words.some((w) => w?.toLowerCase().includes(q));
  const chosen = [...picked].filter((n) => !bases.has(n));
  const n = chosen.length;
  const goners = list.filter((p) => dropping.has(p.id));
  const busy = add.isPending || remove.isPending;
  const changes = n + goners.length;

  const toggle = (name: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  /** One profile the printer has, ticked or unticked. */
  const toggleOwn = (id: string) =>
    setDropping((now) => {
      const next = new Set(now);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  /** A stock profile already on the printer: unticking it takes every profile built on it, copies too. */
  const toggleStock = (name: string) =>
    setDropping((now) => {
      const ids = onBase(name).map((p) => p.id);
      const allGoing = ids.every((id) => now.has(id));
      const next = new Set(now);
      for (const id of ids)
        if (allGoing) next.delete(id);
        else next.add(id);
      return next;
    });
  const reset = () => {
    setPicked(new Set());
    setDropping(new Set());
    setQuery("");
    setCreating(false);
    form.reset();
  };
  const close = () => {
    if (busy || form.busy) return;
    reset();
    setTab(list.length ? SELECTED : "all");
    onClose();
  };
  const save = async () => {
    try {
      for (const p of goners) await remove.mutateAsync(p.id);
    } catch (e) {
      toast.oops(e);
      return;
    }
    if (n === 0) {
      close();
      return;
    }
    add.mutate(
      { kind, bases: chosen },
      {
        onSuccess: close,
        onError: (e) => {
          const done = (e as { added?: ProfileView[] }).added ?? [];
          setDropping(new Set());
          // Those added stay added; only the rest stay ticked, to try again.
          if (done.length) setPicked(new Set(chosen.filter((c) => !done.some((d) => d.base === c))));
          toast.oops(done.length ? new Error(`Added ${done.length} of ${chosen.length}, then: ${e.message}`) : e);
        },
      },
    );
  };

  const form = useNewProfile({
    code,
    rows,
    materials: materials.filter((m) => m !== "Other"),
    taken: list.map((p) => p.name),
    onBack: () => setCreating(false),
    onMade: () => {
      setCreating(false);
      setQuery("");
      setTab(SELECTED);
    },
  });

  const own = list.filter((p) => matches(p.name, p.base, p.filamentType));
  const toAdd = rows.filter((r) => chosen.includes(r.name) && matches(r.label, r.name));
  const shown = rows.filter((r) => (tab === "all" || r.group === tab) && matches(r.label, r.name));

  return (
    <Dialog
      open={open}
      onClose={close}
      wide
      title={creating ? "New filament profile" : WORDS[kind].add}
      footer={
        creating ? (
          form.footer
        ) : (
          <>
            {kind === "filament" && (
              <Button kind="ghost" icon="plus" onClick={() => setCreating(true)} disabled={busy || !stock.data}>
                New profile
              </Button>
            )}
            <span className="tnum mr-auto self-center text-[0.86rem] text-quiet">
              {changes === 0 ? "" : [n ? `${n} to add` : "", goners.length ? `${goners.length} to remove` : ""].filter(Boolean).join(" · ")}
            </span>
            <Button onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button kind="main" icon={goners.length && !n ? "trash" : "check"} disabled={changes === 0} busy={busy && "Saving"} onClick={() => void save()}>
              {goners.length && !n ? (goners.length === 1 ? "Remove profile" : `Remove ${goners.length} profiles`) : n && !goners.length ? (n === 1 ? "Add profile" : `Add ${n} profiles`) : "Save"}
            </Button>
          </>
        )
      }
    >
      {creating ? (
        form.body
      ) : (
        <div className="flex flex-col gap-3">
          {goners.length > 0 && (
            <p className="m-0 text-[0.86rem] font-semibold text-back-deep" role="status">
              Removes {goners.map((p) => p.name).join(", ")}
              {goners.some((p) => Object.keys(p.overrides).length > 0 || p.colours.length > 0) ? ", with their own settings and colours." : "."}
            </p>
          )}
          <SearchField value={query} onChange={setQuery} placeholder="Search the profiles" />
          <Tabs
            size="s"
            scroll
            label="Show"
            value={tab}
            onChange={setTab}
            items={[{ value: SELECTED, label: "Selected", count: list.length + n }, { value: "all", label: "All" }, ...(materials.length > 1 ? materials.map((m) => ({ value: m, label: m })) : [])]}
          />
          <div className="max-h-[min(52vh,26rem)] overflow-y-auto">
            {stock.error ? (
              <p className="m-0 text-[0.9rem] font-semibold text-back-deep">{stock.error.message}</p>
            ) : !stock.data ? (
              <Skeleton className="h-40" />
            ) : tab === SELECTED ? (
              own.length + toAdd.length === 0 ? (
                <p className="m-0 py-6 text-center text-[0.9rem] text-quiet">{q ? "Nothing matches." : "None yet. Tick some on the All tab."}</p>
              ) : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {own.map((p) => (
                    <PickRow
                      key={p.id}
                      label={p.name}
                      sub={[basedOnOther(p) ? `Based on ${presetName(p.base)}` : "", p.filamentType ?? "", p.hidden ? "Hidden" : ""]}
                      checked={!dropping.has(p.id)}
                      tag={dropping.has(p.id) ? "Removing" : null}
                      busy={busy}
                      onFlip={() => toggleOwn(p.id)}
                    />
                  ))}
                  {toAdd.map((r) => (
                    <PickRow key={r.name} label={r.label} sub={[r.ending ?? "", r.hint]} checked tag="To add" busy={busy} onFlip={() => toggle(r.name)} />
                  ))}
                </ul>
              )
            ) : shown.length === 0 ? (
              <p className="m-0 py-6 text-center text-[0.9rem] text-quiet">Nothing matches.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col p-0">
                {shown.map((r) => {
                  const mine = onBase(r.name);
                  const already = mine.length > 0;
                  const going = already && mine.every((p) => dropping.has(p.id));
                  // Added under its own name (an eSUN copy of a Generic profile): say so, or it looks missing.
                  const renamed = mine.filter((p) => p.name !== r.label).map((p) => p.name);
                  return (
                    <PickRow
                      key={r.name}
                      label={r.label}
                      ending={r.ending}
                      sub={[r.hint, r.mine ? "Set up by the makerspace" : "", renamed.length ? `Added as ${renamed.join(", ")}` : ""]}
                      checked={already ? !going : picked.has(r.name)}
                      tag={already ? (going ? "Removing" : "Added") : null}
                      busy={busy}
                      onFlip={() => (already ? toggleStock(r.name) : toggle(r.name))}
                    />
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

const pick = (l: { name: string; ending: string | null }) => ({ label: l.name, ending: l.ending });

/** One row of the Add box: the whole row toggles; the tick box is the keyboard's way in. */
function PickRow({
  label,
  ending,
  sub,
  checked,
  tag,
  busy,
  onFlip,
}: {
  label: string;
  ending?: string | null;
  sub: string[];
  checked: boolean;
  tag: string | null;
  busy: boolean;
  onFlip: () => void;
}) {
  const said = sub.filter(Boolean).join(" · ");
  return (
    <li>
      <div onClick={() => !busy && onFlip()} className={`swipe flex w-full items-center gap-2.5 px-2.5 py-2 text-left ${busy ? "cursor-not-allowed" : "cursor-pointer"}`}>
        <Checkbox checked={checked} disabled={busy} label={label} onChange={onFlip} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[0.92rem] font-medium">
            {label}
            {ending && <span className="ml-1.5 text-[0.78rem] font-normal text-faint">{ending}</span>}
          </span>
          {said && <span className="block truncate text-[0.8rem] text-quiet">{said}</span>}
        </span>
        {tag && <Tag>{tag}</Tag>}
      </div>
    </li>
  );
}

type StockRow = { name: string; label: string; ending: string | null; group: string; hint: string };

/**
 * The Add box's other face, for a filament profile of its own: a name, the stock profile it starts from
 * (searched), and its material, filled in from that profile. Made at once; the box then shows it on its
 * Selected tab. Answers the form and its buttons, for the one box to show.
 */
function useNewProfile({ code, rows, materials, taken, onBack, onMade }: { code: string; rows: StockRow[]; materials: string[]; taken: string[]; onBack: () => void; onMade: () => void }) {
  const create = useCreateProfile(code);
  const [name, setName] = useState("");
  const [from, setFrom] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // The material follows the profile picked until someone picks one.
  const [material, setMaterial] = useState<string | null>(null);
  const base = rows.find((r) => r.name === from) ?? null;
  const type = material ?? (base?.group && base.group !== "Other" ? base.group : null);
  const clean = name.trim();
  const clash = clean && taken.some((t) => t.toLowerCase() === clean.toLowerCase()) ? "This printer already has a profile with that name." : null;
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) => !q || r.label.toLowerCase().includes(q) || r.group.toLowerCase().includes(q));
  const fields = (create.error as { fields?: Record<string, string> } | null)?.fields ?? {};
  const reset = () => {
    setName("");
    setFrom(null);
    setQuery("");
    setMaterial(null);
    create.reset();
  };
  const back = () => {
    reset();
    onBack();
  };
  const make = () => {
    if (!clean || !base || clash) return;
    create.mutate(
      { kind: "filament", base: base.name, name: clean, ...(type && type !== base.group ? { filamentType: type } : {}) },
      {
        onSuccess: () => {
          reset();
          onMade();
        },
      },
    );
  };

  return {
    busy: create.isPending,
    reset,
    footer: (
      <>
        <Button kind="ghost" icon="left" onClick={back} disabled={create.isPending} className="mr-auto">
          Back
        </Button>
        <Button kind="main" icon="check" disabled={!clean || !base || Boolean(clash)} busy={create.isPending && "Creating"} onClick={make}>
          Create
        </Button>
      </>
    ),
    body: (
      <div className="flex flex-col gap-3">
        <TextField label="Name" placeholder="eSUN PLA-Matte" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} error={clash ?? fields.name ?? undefined} />
        <div className="flex flex-col gap-1.5">
          <span className="text-[0.86rem] font-semibold text-text">Start from</span>
          <SearchField value={query} onChange={setQuery} placeholder="Search the stock profiles" />
          <ul role="radiogroup" aria-label="Start from" className="m-0 flex max-h-[min(36vh,18rem)] list-none flex-col overflow-y-auto p-0">
            {shown.length === 0 && <li className="py-4 text-center text-[0.9rem] text-quiet">Nothing matches.</li>}
            {shown.map((r) => {
              const on = r.name === from;
              return (
                <li key={r.name}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setFrom(r.name)}
                    className={`swipe flex w-full cursor-pointer items-center gap-2.5 px-2.5 py-1.5 text-left ${on ? "font-semibold text-link" : ""}`}
                  >
                    <span className="min-w-0 flex-1 truncate text-[0.9rem]">
                      {r.label}
                      {r.ending && <span className="ml-1.5 text-[0.78rem] font-normal text-faint">{r.ending}</span>}
                    </span>
                    <span className="text-[0.78rem] text-quiet">{r.hint}</span>
                    {on && <PixelIcon name="check" size={12} className="flex-none" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        {base && materials.length > 0 && (
          <Select
            label="Material"
            value={type ?? materials[0]!}
            onChange={setMaterial}
            options={materials.map((m) => ({ value: m, label: m }))}
            hint={type === base.group || !type ? `As ${base.label}.` : `${base.label} is ${base.group}; this one is set to ${type}.`}
            error={fields.filamentType}
          />
        )}
        {create.error && !fields.name && !fields.filamentType && <p className="m-0 text-[0.86rem] font-semibold text-back-deep">{create.error.message}</p>}
      </div>
    ),
  };
}

/* ---------- syncing with other printers ---------- */

function SyncDialog({ kind, printer, group, open, onClose }: { kind: ProfileKind; printer: PrinterView; group: ProfileGroupView; open: boolean; onClose: () => void }) {
  const printers = usePrinters();
  const sync = useSyncProfiles(printer.code);
  const toast = useToast();
  const members = group.printers.map((p) => p.code).filter((c) => c !== printer.code);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const chosen = picked ?? new Set(members);
  const others = (printers.data ?? []).filter((p) => p.code !== printer.code);
  const why = (p: PrinterView): string | null =>
    p.engine !== printer.engine ? "Sliced with another slicer" : p.machinePreset !== printer.machinePreset ? `A different printer or nozzle (${p.model}, ${p.nozzle} mm)` : null;
  const close = () => {
    setPicked(null);
    onClose();
  };
  const save = () =>
    sync.mutate(
      { kind, printers: [...chosen] },
      {
        onSuccess: () => {
          const names = others.filter((p) => chosen.has(p.code)).map((p) => p.name);
          toast.say(names.length ? `${WORDS[kind].title} shared with ${names.join(", ")}.` : `${WORDS[kind].title} are the ${printer.name}'s own.`);
          close();
        },
        onError: (e) => toast.oops(e),
      },
    );

  return (
    <Dialog
      open={open}
      onClose={close}
      title={`Sync ${WORDS[kind].title.toLowerCase()}`}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="main" icon="check" busy={sync.isPending && "Saving"} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="m-0 text-[0.9rem] leading-snug text-quiet">Synced printers share one list: a change on one shows on all. Profiles with the same name show once.</p>
        {others.length === 0 ? (
          <p className="m-0 text-[0.9rem] text-quiet">There are no other printers.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {others.map((p) => {
              const reason = why(p);
              const on = chosen.has(p.code);
              return (
                <li key={p.code} className="flex flex-col gap-0.5">
                  <Checkbox
                    showLabel
                    label={p.name}
                    checked={on}
                    // One already synced can always be let go, even if it no longer fits.
                    disabled={Boolean(reason) && !on}
                    onChange={(next) => {
                      const set = new Set(chosen);
                      if (next) set.add(p.code);
                      else set.delete(p.code);
                      setPicked(set);
                    }}
                  />
                  {reason && <span className="pl-[28px] text-[0.8rem] text-faint">{reason}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
