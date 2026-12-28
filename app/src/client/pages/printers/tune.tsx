import { useEffect, useRef, useState } from "react";

import { useTune } from "@client/lib/api";
import { Tabs, type TabItem } from "@client/ui/tabs";
import { useToast } from "@client/ui/toast";
import type { PrinterView } from "@shared/api";
import { tuneProblem, type TuneInput } from "@shared/printer-controls";
import type { SpeedMode } from "@shared/printer-state";

import { Group, Why } from "./toolhead";
import { onlineOf } from "./words";

/** What the fan moves by, in percent. */
const FAN_STEP = 10;

const SPEEDS: TabItem<SpeedMode>[] = [
  { value: "silent", label: "Silent" },
  { value: "standard", label: "Standard" },
  { value: "sport", label: "Sport" },
  { value: "ludicrous", label: "Ludicrous" },
];

/** The fan and speed can be shown: a Voron whose Pretty Screen is answering. */
export const canTune = (printer: PrinterView) => onlineOf(printer.live)?.screen?.status === "online";

/** The fan and the speed of a Voron with Pretty Screen, while it prints too. `alone`: nothing else in the box above it. */
export function Tune({ printer, alone }: { printer: PrinterView; alone?: boolean }) {
  const toast = useToast();
  const tune = useTune();
  const live = onlineOf(printer.live);
  if (!live || !canTune(printer)) return null;
  const problem = tuneProblem(printer);
  const set = (input: TuneInput) => tune.mutate({ code: printer.code, input }, { onError: (error) => toast.oops(error) });
  return (
    <fieldset
      disabled={problem !== null}
      className={`m-0 flex min-w-0 flex-col gap-4 border-0 p-0 ${alone ? "[&>section:first-child]:border-t-0 [&>section:first-child]:pt-0" : ""} ${problem ? "[&>section]:opacity-50 [&_button]:cursor-not-allowed" : ""}`}
    >
      <Fan fan={live.fan ?? null} onSet={(fan) => set({ fan })} />
      <Group title="Speed">
        {/* None is on when the speed was set to something in between. */}
        <Tabs size="s" label="Speed" className="self-start" items={SPEEDS} value={(live.speedMode ?? "") as SpeedMode} onChange={(speed) => speed !== live.speedMode && set({ speed })} />
      </Group>
      {problem && <Why>{problem}</Why>}
    </fieldset>
  );
}

/** The part cooling fan: the number follows the thumb, the printer hears it once, on letting go. */
function Fan({ fan, onSet }: { fan: number | null; onSet: (fan: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const keyDown = useRef(false);
  const done = () => {
    keyDown.current = false;
    if (draft === null) return;
    setDraft(null);
    if (draft !== fan) onSet(draft);
  };
  const latest = useRef(done);
  latest.current = done;
  // The browser's own "change" comes once, on letting go; React's onChange is every step of the way.
  useEffect(() => {
    const el = input.current;
    const change = () => !keyDown.current && latest.current();
    el?.addEventListener("change", change);
    return () => el?.removeEventListener("change", change);
  }, []);
  const shown = draft ?? fan;
  const share = Math.max(0, Math.min(100, shown ?? 0)) / 100;
  return (
    <Group title="Fan" aside={<span className="tnum font-mono text-[0.88rem] font-semibold">{shown === null ? "–" : `${Math.round(shown)}%`}</span>}>
      {/* The browser's own slider, unseen, over one drawn like the sliced view's. */}
      <div className="group relative h-7">
        <span aria-hidden className="absolute inset-x-0 top-1/2 h-[8px] -translate-y-1/2 rounded-full border-2 border-text bg-card" />
        <span
          aria-hidden
          className="absolute left-0 top-1/2 h-[8px] -translate-y-1/2 rounded-full border-2 border-text bg-[repeating-linear-gradient(-45deg,#ffd23f_0_3px,#ffe68a_3px_6px)]"
          style={{ width: `calc(8px + ${share} * (100% - 16px))` }}
        />
        <span
          aria-hidden
          className="absolute top-1/2 block h-[22px] w-[14px] -translate-x-1/2 -translate-y-1/2 rounded-[5px_7px_6px_7px] border-2 border-text bg-[#ffd23f] shadow-[2px_2px_0_var(--color-text)] transition-transform motion-reduce:transition-none group-has-[:focus-visible]:ring-[3px] group-has-[:focus-visible]:ring-link/70 group-has-[:enabled:hover]:scale-110"
          style={{ left: `calc(8px + ${share} * (100% - 16px))` }}
        />
        <input
          ref={input}
          type="range"
          min={0}
          max={100}
          step={FAN_STEP}
          value={shown ?? 0}
          onChange={(e) => setDraft(Number(e.target.value))}
          onKeyDown={(e) => (keyDown.current = /^(Arrow|Page|Home|End)/.test(e.key))}
          onKeyUp={done}
          onBlur={done}
          aria-label="Fan speed in percent"
          aria-valuetext={shown === null ? "Not known" : `${Math.round(shown)} percent`}
          className="absolute inset-0 m-0 size-full cursor-pointer touch-pan-y opacity-0 disabled:cursor-not-allowed"
        />
      </div>
    </Group>
  );
}
