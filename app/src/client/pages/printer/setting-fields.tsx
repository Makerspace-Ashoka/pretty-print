import { useId, type ReactNode } from "react";

import { IconButton } from "@client/ui/button";
import { Checkbox } from "@client/ui/checkbox";
import { boxClass } from "@client/ui/fields";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Select } from "@client/ui/select";
import { Tip } from "@client/ui/tooltip";
import { OTHERS, firstOf, isNumberText, isOn, isSplit, writeAll, writeAt, type ProfileField } from "@shared/profile-fields";
import type { ProfileValue } from "@shared/profiles";

/*
 * The slicer-style rows the profile editor and the Printer settings box share:
 * a setting's name, its box (greyed with what it inherits until changed), and
 * ↺ once changed; and the small labelled groups they sit in.
 */

export const badNumber = (f: ProfileField, v: ProfileValue | undefined) => f.kind === "number" && v !== undefined && [v].flat().some((x) => x !== "" && !isNumberText(x));

export type FieldGroup = { title: string; fields: ProfileField[]; /** One column, for raw keys and long values. */ wide?: boolean };

/** A tab's fields in their small groups, in the order they are listed. */
export function groupsOf(fields: ProfileField[]): FieldGroup[] {
  const out: FieldGroup[] = [];
  for (const f of fields) {
    const last = out[out.length - 1];
    if (last && last.title === f.group) last.fields.push(f);
    else out.push({ title: f.group, fields: [f] });
  }
  return out;
}

/** Small labelled groups with a thin rule between them; two columns on a wide screen. */
export function Groups({ groups, row }: { groups: FieldGroup[]; row: (f: ProfileField) => ReactNode }) {
  return (
    <div className="flex flex-col divide-y divide-rule/70">
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title} className="py-3 first:pt-0 last:pb-0">
          <h4 className="m-0 mb-1.5 text-[0.74rem] font-semibold uppercase tracking-[0.06em] text-faint">{g.title}</h4>
          <div className={g.wide ? "flex flex-col" : "grid gap-x-6 sm:grid-cols-2"}>{g.fields.map(row)}</div>
        </section>
      ))}
    </div>
  );
}

const said = (v: string) => (v === "nil" ? "Not set" : v);

/** A small marker dot: this was changed. */
export const ChangedDot = ({ className = "" }: { className?: string }) => <span aria-hidden className={`inline-block size-2 flex-none rounded-full bg-flame shadow-[0_0_0_1.5px_var(--color-ink)] ${className}`} />;

/** One setting: its name, its box (or a box per extruder when they differ), and ↺ once changed. */
export function FieldRow({
  field,
  value,
  inherited,
  edited,
  changed,
  onSet,
  onReset,
  unset = "",
  locked,
  dot,
  maxLength,
  splitWords,
}: {
  field: ProfileField;
  value: ProfileValue | undefined;
  inherited: ProfileValue | undefined;
  /** In the draft, even if it matches what it inherits (while typing). */
  edited: boolean;
  changed: boolean;
  onSet: (v: ProfileValue) => void;
  onReset: () => void;
  /** What the greyed box says when nothing is inherited, e.g. "Slicer default". */
  unset?: string;
  /** Shown but not changeable; the reason is the lock's label. */
  locked?: string;
  /** A marker dot by the name once changed, as well as the bar. */
  dot?: boolean;
  maxLength?: number;
  /** What each box of a split value is, e.g. ["normal", "silent"]; "extruder 1", "extruder 2"… by default. */
  splitWords?: readonly string[];
}) {
  const id = useId();
  const like = inherited ?? value;
  const split = isSplit(value) || isSplit(inherited);
  const others = field.tab === OTHERS;
  const none = inherited === undefined && !edited;
  const nth = (i: number) => splitWords?.[i] ?? `extruder ${i + 1}`;

  const box = (text: string, placeholder: string, write: (t: string) => void, label: string, i?: number) => {
    const bad = field.kind === "number" && text !== "" && !isNumberText(text);
    const long = field.kind === "text" && (text.length > 48 || text.includes("\n") || placeholder.length > 48 || placeholder.includes("\n"));
    const common = {
      id: i === undefined ? id : `${id}-${i}`,
      "aria-label": label,
      "aria-invalid": bad || undefined,
      value: locked ? placeholder : text,
      placeholder: locked ? undefined : placeholder,
      readOnly: Boolean(locked) || undefined,
      maxLength,
      title: i !== undefined && splitWords ? nth(i) : undefined,
    };
    const look = `${boxClass(bad, Boolean(locked))} min-w-0 w-full px-2.5 text-[0.9rem] ${field.kind === "number" ? "tnum" : ""} ${locked ? "!cursor-text" : ""}`;
    return long ? (
      <textarea key={common.id} {...common} spellCheck={false} rows={3} className={`${look} resize-y py-1.5 font-mono text-[0.8rem] leading-snug`} onChange={(e) => write(e.target.value)} />
    ) : (
      <input key={common.id} {...common} inputMode={field.kind === "number" ? "decimal" : undefined} className={`${look} h-9`} onChange={(e) => write(e.target.value)} />
    );
  };

  let control: ReactNode;
  if (locked) {
    const list = Array.isArray(inherited) && isSplit(inherited) ? inherited : [firstOf(inherited)];
    control =
      list.length > 1 ? (
        <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(list.length, 4)}, minmax(0, 1fr))` }}>
          {list.map((x, i) => box("", x, () => {}, `${field.label}, ${nth(i)}`, i))}
        </div>
      ) : (
        box("", list[0] ?? "", () => {}, field.label)
      );
  } else if (field.kind === "bool") {
    control = (
      <span className="flex items-center gap-2">
        <Checkbox checked={isOn(firstOf(value))} label={field.label} onChange={(next) => onSet(writeAll(like, next ? "1" : "0"))} />
        {none && unset && <span className="text-[0.8rem] text-faint">{unset}</span>}
      </span>
    );
  } else if (field.kind === "enum") {
    const now = firstOf(value);
    const options = [...(field.options ?? [])];
    if (now && !options.some((o) => o.value === now)) options.push({ value: now, label: now });
    control = <Select size="s" hideLabel label={field.label} value={now || null} placeholder={unset || undefined} onChange={(v) => onSet(writeAll(like, v))} options={options} />;
  } else if (split) {
    const from = (Array.isArray(inherited) ? inherited : (value as string[])) ?? [];
    const list = edited && Array.isArray(value) ? value : from;
    control = (
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(list.length, 4)}, minmax(0, 1fr))` }}>
        {list.map((x, i) => box(edited ? x : "", said(from[i] ?? ""), (t) => onSet(writeAt(list, i, t === "" ? (from[i] ?? "") : t)), `${field.label}, ${nth(i)}`, i))}
      </div>
    );
  } else {
    control = box(edited ? firstOf(value) : "", inherited === undefined ? unset : said(firstOf(inherited)), (t) => (t === "" ? onReset() : onSet(writeAll(like, t))), field.label);
  }

  return (
    <div
      className={`grid items-center gap-2.5 border-l-[3px] py-1 pl-2.5 ${others ? "grid-cols-[minmax(0,1fr)_minmax(0,15rem)_1.75rem]" : "grid-cols-[minmax(0,1fr)_minmax(0,9.5rem)_1.75rem]"} ${changed ? "border-flame" : "border-transparent"}`}
    >
      <label htmlFor={field.kind === "bool" || field.kind === "enum" ? undefined : split ? `${id}-0` : id} className="min-w-0" title={field.key}>
        {dot && changed && <ChangedDot className="mr-1.5 align-middle" />}
        <span className={`text-[0.9rem] font-medium leading-tight ${changed ? "font-semibold text-text" : ""}`}>{field.label}</span>
        {field.unit && <span className="ml-1 whitespace-nowrap text-[0.78rem] text-faint">{field.unit}</span>}
        {others && <span className="block truncate font-mono text-[0.72rem] leading-tight text-faint">{field.key}</span>}
      </label>
      <div className="min-w-0">{control}</div>
      {locked ? (
        <Tip text={locked}>
          <span tabIndex={0} aria-label={locked} className="grid size-7 place-items-center text-faint outline-none focus-visible:outline-3 focus-visible:outline-link">
            <PixelIcon name="lock" size={14} />
          </span>
        </Tip>
      ) : changed ? (
        <IconButton size="s" icon="undo" label={`Back to ${inherited === undefined ? "not set" : said(firstOf(inherited))}`} onClick={onReset} />
      ) : (
        <span />
      )}
    </div>
  );
}
