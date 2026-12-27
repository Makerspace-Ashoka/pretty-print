import { useEffect, useState, type ReactNode } from "react";

import { usePrintOptions } from "@client/lib/api";
import { useCalibrations, useSaveCalibrationResult, useStartCalibration } from "@client/lib/calibration";
import { Badge } from "@client/ui/badge";
import { Button } from "@client/ui/button";
import { TextField } from "@client/ui/fields";
import { Dialog } from "@client/ui/overlay";
import { PartThumb } from "@client/ui/part-thumb";
import { PixelIcon, type IconName } from "@client/ui/pixel/icons";
import { Select, Swatch } from "@client/ui/select";
import { Skeleton } from "@client/ui/surface";
import { Tabs } from "@client/ui/tabs";
import type { Tone } from "@client/ui/status";
import type { PrinterView } from "@shared/api";
import { TESTS, rangeProblem, testsFor, type CalibrationStatus, type CalibrationTest, type CalibrationView } from "@shared/calibration";
import { relativeTime } from "@shared/format";
import { hasNozzleChoice, isToolchanger, mm, nozzleChoices, sameNozzleSize } from "@shared/nozzles";
import type { PrinterProfiles, ProfileView } from "@shared/profiles";

import { SendOptionsDialog, type SendFor } from "../plate/send";
import { nozzleSizesOf } from "../plate-builder/choices";
import { FIRST_TEST, LIVE_RUN, calibrationInput, chosenWords, defaultTray, ownModelOf, parseRange, rangeText, runAction, stepWords, type OwnPlacement, type RangeText } from "./calibrate-logic";
import { profileColourLook } from "./colours";
import { OwnModelPick, useOwnUpload } from "./own-model";
import { UploadBar, uploadOf, type Upload } from "../printers/upload";

/** Where the box was opened from: the section's button (no profile) or a profile's menu. */
export type CalibrateTarget = { profileId: string | null; opened: number };

type Tab = "run" | "runs";

/** A group's name inside the box, the way a field's label looks. */
const GroupLabel = ({ id, children, aside }: { id: string; children: ReactNode; aside?: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-2">
    <span id={id} className="text-[0.86rem] font-semibold text-text">
      {children}
    </span>
    {aside}
  </div>
);

/** A test print's model, drawn small; drawn once from the slicers' own files into public/test-prints. An uploaded model has no drawing: a plain cube stands in. */
const TestPicture = ({ test, size }: { test: CalibrationTest; size: number }) =>
  TESTS[test].kind === "print" ? <PartThumb part={{ id: test, title: TESTS[test].name, pictureUrl: test === "own-model" ? null : `/test-prints/${test}.png`, colourHex: null }} size={size} tip={false} /> : null;

/** A refusal or a failure, said in the box itself. */
const Problem = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="m-0 flex items-start gap-1.5 text-[0.86rem] font-medium text-back-deep">
    <PixelIcon name="warning" size={12} className="mt-[3px] flex-none" />
    <span className="min-w-0">{children}</span>
  </p>
);

/** The little rounded pick used for swatches and spools: a wash when on, a blue ring under the keyboard. */
const pickClass = (on: boolean, off = false) =>
  `outline-none transition-colors focus-visible:outline-3 focus-visible:outline-link rounded-[7px_3px_6px_4px/4px_6px_3px_7px] ${
    on ? "bg-link-wash" : off ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:bg-text/[0.06]"
  }`;

/**
 * Calibration prints for this printer, from its filament profiles: pick a
 * profile and colour, a test and its range, and the spool to print from;
 * then slice and send it. Its runs are on the second tab, where a printed
 * one's result is picked and saved to the profile.
 */
export function CalibrateDialog({ printer, data, target, onClose }: { printer: PrinterView; data: PrinterProfiles; target: CalibrateTarget | null; onClose: () => void }) {
  const open = Boolean(target);
  const runs = useCalibrations(printer.code, open);
  const [tab, setTab] = useState<Tab>("run");
  // Wider while an uploaded model stands on its bed, so the 3D view has room.
  const [wide, setWide] = useState(false);
  // Kept while the box slides away, so it doesn't empty as it goes; each opening starts on a new test.
  const [shown, setShown] = useState(target);
  if (target && target !== shown) {
    setShown(target);
    setTab("run");
    setWide(false);
  }
  const live = (runs.data ?? []).filter((r) => LIVE_RUN.has(r.status)).length;

  return (
    <Dialog open={open} onClose={onClose} top width={wide && tab === "run" ? "48rem" : "40rem"} title="Calibrate">
      <div className="flex flex-col gap-4">
        <Tabs
          size="s"
          label="Calibrate"
          value={tab}
          onChange={setTab}
          items={[
            { value: "run", label: "New test" },
            { value: "runs", label: "Recent runs", count: live || undefined },
          ]}
        />
        {shown && (
          // The new test stays mounted behind the runs tab, so a look at the runs doesn't lose what was typed.
          <div hidden={tab !== "run"}>
            <NewTest key={shown.opened} printer={printer} data={data} from={shown.profileId} onSent={() => setTab("runs")} onClose={onClose} onWide={setWide} />
          </div>
        )}
        {shown && tab === "runs" && <RecentRuns printer={printer} data={data} runs={runs} />}
      </div>
    </Dialog>
  );
}

/* ---------- a new test ---------- */

function NewTest({
  printer,
  data,
  from,
  onSent,
  onClose,
  onWide,
}: {
  printer: PrinterView;
  data: PrinterProfiles;
  from: string | null;
  onSent: () => void;
  onClose: () => void;
  /** An uploaded model is on the bed: the box can be wider. */
  onWide: (wide: boolean) => void;
}) {
  const start = useStartCalibration(printer.code);
  const tests = testsFor(printer.engine, printer.model);
  const profiles = data.filaments;

  const [profileId, setProfileId] = useState<string | null>(() => profiles.find((p) => p.id === from)?.id ?? profiles[0]?.id ?? null);
  const profile = profiles.find((p) => p.id === profileId) ?? null;
  const [colourId, setColourId] = useState<string | null>(null);
  const [test, setTest] = useState<CalibrationTest>(() => (tests.some((t) => t.id === FIRST_TEST) ? FIRST_TEST : (tests[0]?.id ?? FIRST_TEST)));
  const spec = TESTS[test];

  // The range starts again whenever the test or the material changes.
  const rangeKey = `${test}|${profile?.id ?? ""}`;
  const [typed, setTyped] = useState<{ key: string; text: RangeText }>(() => ({ key: rangeKey, text: rangeText(test, profile?.filamentType) }));
  const text = typed.key === rangeKey ? typed.text : rangeText(test, profile?.filamentType);
  const type = (field: keyof RangeText, value: string) => setTyped({ key: rangeKey, text: { ...text, [field]: value } });
  const range = parseRange(test, text);
  const problem = spec.range ? rangeProblem(test, range) : null;
  const steps = stepWords(test, range);

  // The nozzle size, as the slicer offers it: the printer's own until another is picked.
  const option = usePrintOptions().data?.find((p) => p.code === printer.code);
  const sizes = option ? nozzleSizesOf(option, printer) : [];
  const [nozzle, setNozzle] = useState<string | null>(null);
  const size = nozzle && sizes.some((z) => sameNozzleSize(z, nozzle)) ? nozzle : null;
  const heads = printer.live ? nozzleChoices(printer, printer.live) : [];
  const heldBy = (z: string) => [...heads.filter((h) => h.diameter != null && sameNozzleSize(h.diameter, z)).map((h) => h.label.replace(/ nozzle$/, "")), ...(heads.some((h) => h.swaps?.some((d) => sameNozzleSize(d, z))) ? ["Rack"] : [])].join(", ");

  // The spool to start on in the send box: the matched one for this profile and colour.
  const trays = printer.link === "bambu" ? data.trays : [];
  const tray = defaultTray(trays, profile, colourId);
  // Spools, nozzles, hotends or toolheads to choose between: the send box asks, as it does for a plate.
  const asks = printer.link === "bambu" || hasNozzleChoice(printer, printer.live) || isToolchanger(printer, printer.live);
  const [asking, setAsking] = useState(false);

  // "Upload a model": the file, kept should another test be picked for a moment, and where it stands on the bed.
  const ownTest = test === "own-model";
  const own = useOwnUpload();
  const [placement, setPlacement] = useState<OwnPlacement | null>(null);
  const upload = ownTest ? (own.file?.upload ?? null) : null;
  const model = ownModelOf(upload, placement);
  // Nothing to send until a model is up and fits.
  const waiting = ownTest && !model;
  const wide = Boolean(upload);
  useEffect(() => onWide(wide), [wide, onWide]);

  const pickProfile = (id: string) => {
    setProfileId(id);
    setColourId(null);
    start.reset();
  };
  const go = (where: { tray: number | null; extruder: number | null; bedLevelling?: boolean; timelapse?: boolean }) => {
    if (!profile || problem || waiting || start.isPending) return;
    start.mutate(calibrationInput({ test, profileId: profile.id, colourId, range, nozzle: size, model, ...where }), {
      onSuccess: () => {
        setAsking(false);
        onSent();
      },
    });
  };
  const send = () => {
    if (!profile || problem || waiting) return;
    if (!asks) return go({ tray: null, extruder: null });
    start.reset();
    setAsking(true);
  };
  const colour = profile?.colours.find((c) => c.id === colourId);
  const look = colour ? profileColourLook(colour) : null;
  const sendPlate: SendFor | null = profile && {
    what: model ? model.name : spec.name,
    filament: profile.filamentType ?? "PLA",
    colourName: look?.name ?? profile.name,
    colourHex: look?.hex ?? "#ffffff",
    nozzle: size,
    pictureUrl: spec.kind === "print" && !ownTest ? `/test-prints/${spec.id}.png` : null,
    ...(model && placement ? { reach: placement.reach } : {}),
    filaments: [{ material: profile.filamentType ?? "PLA", colourName: look?.name ?? profile.name, colourHex: look?.hex ?? "#ffffff", profile: profile.name, spoolColourId: null, tray, extruder: null }],
  };

  if (profiles.length === 0) {
    return <p className="m-0 text-[0.9rem] leading-snug text-quiet">This printer has no filament profiles yet. Add one with the gear button, then calibrate it here.</p>;
  }

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <div className="flex flex-col gap-2.5">
        {sizes.length > 0 && (
          <Select
            label="Nozzle size"
            value={size ?? printer.nozzle}
            onChange={(z) => setNozzle(sameNozzleSize(z, printer.nozzle) ? null : z)}
            options={sizes.map((z) => ({
              value: z,
              label: mm(z),
              hint: option?.reportsNozzle ? (heldBy(z) ? `On ${heldBy(z)}` : undefined) : sameNozzleSize(z, printer.nozzle) ? "The printer's usual nozzle" : undefined,
            }))}
            hint="Sliced for this size. Only nozzles of this size can print it."
          />
        )}
        <Select
          label="Filament"
          value={profileId}
          onChange={pickProfile}
          options={profiles.map((p) => ({ value: p.id, label: p.name, hint: p.filamentType ?? undefined, lead: <Swatch hex={p.colours[0] ? profileColourLook(p.colours[0]).swatch : null} /> }))}
        />
        {profile && profile.colours.length > 0 && <ColourPick profile={profile} value={colourId} onChange={setColourId} />}
      </div>

      <div className="flex flex-col gap-2.5">
        <Select
          label="Test"
          value={test}
          onChange={setTest}
          options={tests.map((t) => ({ value: t.id, label: t.name, hint: t.short, lead: <TestPicture test={t.id} size={40} />, group: t.kind === "print" ? "Test prints" : "Calibration" }))}
          hint={spec.blurb}
        />
        {ownTest && (
          <OwnModelPick
            own={own}
            bed={option?.bed ?? null}
            printerName={printer.name}
            colour={look?.hex ?? "#ffffff"}
            placement={placement}
            onPlace={setPlacement}
            paused={asking}
          />
        )}
        {spec.range && (
          <div className="flex flex-col gap-1.5">
            <div className={`grid gap-2.5 ${spec.range.step ? "grid-cols-3" : "grid-cols-2"}`}>
              <RangeBox label="Start" unit={spec.range.unit} value={text.start} onChange={(v) => type("start", v)} bad={Boolean(problem)} />
              <RangeBox label="End" unit={spec.range.unit} value={text.end} onChange={(v) => type("end", v)} bad={Boolean(problem)} />
              {spec.range.step && <RangeBox label="Step" unit={spec.range.unit} value={text.step} onChange={(v) => type("step", v)} bad={Boolean(problem)} />}
            </div>
            <div aria-live="polite" className="min-h-[1.3rem]">
              {problem ? (
                <p id="calibrate-range-problem" className="m-0 flex items-center gap-1.5 text-[0.84rem] font-medium text-back-deep">
                  <PixelIcon name="warning" size={12} />
                  {problem}
                </p>
              ) : (
                <p className="tnum m-0 text-[0.84rem] text-quiet">{steps ?? "Spread over the tower's height."}</p>
              )}
            </div>
          </div>
        )}
      </div>

      {start.error && !asking && <Problem>{start.error.message}</Problem>}

      {sendPlate && (
        <SendOptionsDialog
          open={asking}
          onClose={() => setAsking(false)}
          title="Slice and send"
          plate={sendPlate}
          printer={printer}
          confirm="Slice and send"
          busy={start.isPending && "Sending"}
          error={start.error}
          problem={null}
          flowTest={false}
          footnote="It is sliced for what you pick here, then starts by itself. Check that the bed is empty."
          onSend={(o) => {
            const first = o.filaments?.[0];
            go({ tray: first ? first.tray : o.amsTray, extruder: first ? first.extruder : (o.extruder ?? null), bedLevelling: o.bedLevelling, timelapse: o.timelapse });
          }}
        />
      )}

      <div className="-mx-6 -mb-5 flex flex-wrap items-center justify-end gap-2.5 border-t-2 border-dashed border-rule bg-well px-6 py-3.5">
        <Button onClick={onClose} disabled={start.isPending}>
          Cancel
        </Button>
        <Button type="submit" kind="main" icon="send" disabled={!profile || Boolean(problem) || waiting} busy={start.isPending && "Sending"}>
          Slice and send
        </Button>
      </div>
    </form>
  );
}

/** One of the range boxes. Free text, so a half-typed number can be fixed; the problem line says what is wrong. */
function RangeBox({ label, unit, value, onChange, bad }: { label: string; unit: string; value: string; onChange: (v: string) => void; bad: boolean }) {
  return (
    <TextField
      label={unit ? `${label} (${unit})` : label}
      inputMode="decimal"
      autoComplete="off"
      className="tnum"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/[^\d.\-]/g, ""))}
      aria-invalid={bad || undefined}
      aria-describedby={bad ? "calibrate-range-problem" : undefined}
    />
  );
}

/** The profile's colours as swatches, the way its row shows them, and its own values with none. */
function ColourPick({ profile, value, onChange }: { profile: ProfileView; value: string | null; onChange: (id: string | null) => void }) {
  const chosen = profile.colours.find((c) => c.id === value);
  const options = [{ id: null, swatch: null, name: "No colour, the profile's own values" }, ...profile.colours.map((c) => ({ id: c.id, ...profileColourLook(c) }))];
  return (
    <div className="flex flex-col gap-1.5">
      <GroupLabel id="calibrate-colour" aside={<span className="truncate text-[0.8rem] text-quiet">{chosen ? profileColourLook(chosen).name : "Profile's own values"}</span>}>
        Colour
      </GroupLabel>
      <div role="radiogroup" aria-labelledby="calibrate-colour" className="flex flex-wrap items-center gap-1">
        {options.map((o) => {
          const on = o.id === value;
          return (
            <button key={o.id ?? "none"} type="button" role="radio" aria-checked={on} aria-label={o.name} title={o.name} onClick={() => onChange(o.id)} className={`grid size-9 place-items-center ${pickClass(on)}`}>
              <Swatch hex={o.swatch} size={18} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- recent runs ---------- */

const STATUS: Record<CalibrationStatus, { label: string; tone: Tone; icon: IconName }> = {
  slicing: { label: "Slicing", tone: "plan", icon: "layers" },
  sending: { label: "Sending", tone: "run", icon: "send" },
  printing: { label: "Printing", tone: "run", icon: "nozzle" },
  printed: { label: "Printed", tone: "done", icon: "check" },
  failed: { label: "Failed", tone: "fail", icon: "x" },
  saved: { label: "Saved", tone: "done", icon: "star" },
};

function RecentRuns({ printer, data, runs }: { printer: PrinterView; data: PrinterProfiles; runs: ReturnType<typeof useCalibrations> }) {
  if (runs.error) return <Problem>{runs.error.message}</Problem>;
  if (!runs.data) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
    );
  }
  if (runs.data.length === 0) return <p className="m-0 py-4 text-center text-[0.9rem] text-quiet">No calibration prints on the {printer.name} yet.</p>;
  return (
    <ul className="m-0 flex max-h-[min(60vh,32rem)] list-none flex-col gap-2 overflow-y-auto p-0">
      {runs.data.map((run) => (
        <RunRow key={run.id} code={printer.code} run={run} data={data} upload={run.status === "sending" ? uploadOf(printer) : null} />
      ))}
    </ul>
  );
}

function RunRow({ code, run, data, upload }: { code: string; run: CalibrationView; data: PrinterProfiles; upload: Upload | null }) {
  const spec = TESTS[run.test];
  const status = STATUS[run.status];
  const action = runAction(run);
  // The printer's own test has one number to show: open from the start.
  const [open, setOpen] = useState(run.test === "bambu-auto-pa");
  // The colour's swatch from the profile as it is now; the name the run kept, should it since have gone.
  const colour = data.filaments.find((p) => p.id === run.profileId)?.colours.find((c) => c.id === run.colourId);
  const swatch = colour ? profileColourLook(colour).swatch : null;
  const chosen = run.status === "saved" ? chosenWords(run) : null;
  const panel = `calibration-${run.id}`;

  return (
    <li className="px flex flex-col gap-2 bg-well px-3 py-2.5 [--px-c:var(--color-rule)]">
      <div className="flex items-start gap-2.5">
        <TestPicture test={run.test} size={44} />
        <Swatch hex={swatch} size={18} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="min-w-0 truncate font-semibold">{run.test === "own-model" ? (run.modelName ?? spec.name) : spec.name}</span>
            <Badge size="s" tone={status.tone} icon={status.icon} live={LIVE_RUN.has(run.status)}>
              {status.label}
            </Badge>
          </div>
          <p className="m-0 mt-0.5 truncate text-[0.82rem] text-quiet">
            {[run.profileName, run.colourName, relativeTime(run.createdAt)].filter(Boolean).join(" · ")}
          </p>
          {upload && <UploadBar upload={upload} className="mt-2" />}
          {chosen && (
            <p className="m-0 mt-1 text-[0.86rem]">
              Saved <span className="tnum font-semibold">{chosen}</span> to the profile.
            </p>
          )}
          {run.status === "failed" && run.error && (
            <div className="mt-1.5">
              <Problem>{run.error}</Problem>
            </div>
          )}
        </div>
        {action && (
          <Button size="s" kind={action === "pick" && !open ? "plain" : "ghost"} trail={open ? "up" : "down"} aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>
            {action === "pick" ? (run.test === "bambu-auto-pa" ? "Result" : "Pick result") : action === "check" ? "What to check" : "Values"}
          </Button>
        )}
      </div>
      {action && open && <div id={panel}>{action === "pick" ? <PickResult code={code} run={run} /> : <ValueList run={run} />}</div>}
    </li>
  );
}

/** What to look for, and the run's values to choose from; saving puts the value in the profile. */
function PickResult({ code, run }: { code: string; run: CalibrationView }) {
  const save = useSaveCalibrationResult(code);
  const spec = TESTS[run.test];
  // The printer's own test answers one value, the K it found: nothing to choose.
  const single = run.values.length === 1;
  const [index, setIndex] = useState<number | null>(single ? 0 : null);
  const go = () => {
    if (index == null || save.isPending) return;
    save.mutate({ id: run.id, index });
  };
  const group = `${run.id}-values`;
  return (
    <div className="flex flex-col gap-2.5 border-t-2 border-dashed border-rule pt-2.5">
      <p id={group} className="m-0 text-[0.86rem] leading-snug text-quiet">
        {spec.lookFor}
      </p>
      {single ? (
        <p className="m-0 flex items-baseline gap-2">
          <span className="tnum text-[1.25rem] font-semibold">{run.values[0]!.label}</span>
          <span className="text-[0.8rem] text-quiet">{run.values[0]!.where}</span>
        </p>
      ) : (
        <div role="radiogroup" aria-labelledby={group} className="grid max-h-[16rem] grid-cols-2 gap-1 overflow-y-auto p-0.5 sm:grid-cols-3">
          {run.values.map((v, i) => {
            const on = index === i;
            return (
              <button key={i} type="button" role="radio" aria-checked={on} onClick={() => setIndex(i)} className={`flex min-w-0 flex-col items-start px-2 py-1.5 text-left leading-tight ${pickClass(on)}`}>
                <span className={`tnum text-[1.02rem] font-semibold ${on ? "text-link" : ""}`}>{v.label}</span>
                <span className="w-full truncate text-[0.74rem] text-quiet">{v.where}</span>
              </button>
            );
          })}
        </div>
      )}
      {save.error && <Problem>{save.error.message}</Problem>}
      <div className="flex justify-end">
        <Button size="s" kind="main" icon="check" disabled={index == null} busy={save.isPending && "Saving"} onClick={go}>
          Save to profile
        </Button>
      </div>
    </div>
  );
}

/** A test whose result is the printer's or the process's, not the filament's: its values to read off, nothing to save. A test print has only what to check. */
function ValueList({ run }: { run: CalibrationView }) {
  return (
    <div className="flex flex-col gap-2.5 border-t-2 border-dashed border-rule pt-2.5">
      <div className="flex items-start gap-3">
        {run.test !== "own-model" && <TestPicture test={run.test} size={88} />}
        <p className="m-0 text-[0.86rem] leading-snug text-quiet">{TESTS[run.test].lookFor}</p>
      </div>
      {run.values.length > 0 && (
        <ul className="m-0 grid max-h-[16rem] list-none grid-cols-2 gap-1 overflow-y-auto p-0 sm:grid-cols-3">
          {run.values.map((v, i) => (
            <li key={i} className="flex min-w-0 flex-col px-2 py-1 leading-tight">
              <span className="tnum text-[0.98rem] font-semibold">{v.label}</span>
              <span className="truncate text-[0.74rem] text-quiet">{v.where}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

