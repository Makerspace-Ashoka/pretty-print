import type { CSSProperties } from "react";

import { gramsText, type Quota } from "@shared/quota";

import { PixelIcon } from "./pixel/icons";

/*
 * Filament used against someone's limit, as one marker bar. The same bar
 * everywhere: a card on the Users page, a cell in All prints, the print
 * drawer, the top of a member's Print page.
 *
 *   <QuotaBar quota={user.quota} size="m" />                        a card
 *   <QuotaBar quota={job.ownerQuota} size="s" adding={job.grams} counted />   an All prints row: this print is already counted
 *   <QuotaBar quota={me.quota} size="l" adding={upload.grams} />    the Print page: what is left after this upload
 *   <QuotaBar quota={q} size="s" label={false} />                   just the bar
 *
 * Within the limit the fill is mint; from 85% it turns yellow; over, the
 * whole bar is pink, an ink tick marks where the limit was and what is past
 * it is hatched. No limit (makers, admins, members whose limit is off): an
 * open-ended sky stroke on a dotted line that grows with what they have used.
 */

export type QuotaBarSize = "s" | "m" | "l";

type Props = {
  quota: Quota;
  /** s: a thin bar and a short number, for a table cell. m: a card. l: the big one, at the top of a panel or a page. */
  size?: QuotaBarSize;
  /** Grams of the print being looked at: drawn as a hatched, lighter slice at the end, and the words say what is left after it. */
  adding?: number | null;
  /** The `adding` grams are already part of `quota.used` (a print that is counted, as in All prints or the print drawer), so the slice sits inside what is used instead of after it. */
  counted?: boolean;
  /** Show the words (default). Off: just the bar, still read out to screen readers. */
  label?: boolean;
  className?: string;
};

/** Where near the limit starts. */
const NEAR = 0.85;

type Mood = "ok" | "near" | "over" | "open";

const FILL: Record<Mood, { solid: string; slice: string; text: string }> = {
  ok: { solid: "bg-done", slice: "bg-done/45", text: "text-done-deep" },
  near: { solid: "bg-part", slice: "bg-part/50", text: "text-part-deep" },
  over: { solid: "bg-back", slice: "bg-back/45", text: "text-back-deep" },
  open: { solid: "bg-wait", slice: "bg-wait/45", text: "text-quiet" },
};

const HEIGHT: Record<QuotaBarSize, string> = { s: "h-[8px]", m: "h-[12px]", l: "h-[18px]" };
const RADIUS: Record<QuotaBarSize, string> = { s: "[--px-r:4px] [--px-b:1.5px]", m: "[--px-r:6px]", l: "[--px-r:8px]" };

const whole = (g: number) => String(Math.round(g));
const pct = (n: number) => `${Math.max(0, Math.min(100, n * 100))}%`;
const at = (vars: Record<string, string>) => vars as CSSProperties;

/** What the bar says, worked out once for the bar, its words and screen readers. */
export function quotaReading(quota: Quota, adding?: number | null, counted = false) {
  const slice = Math.max(0, adding ?? 0);
  const base = Math.max(0, counted ? quota.used - slice : quota.used);
  const total = base + slice;
  const limit = quota.limit;
  if (limit == null) return { limit, base, slice, total, left: null, mood: "open" as Mood };
  const left = limit - total;
  const mood: Mood = total > limit ? "over" : limit > 0 && total >= limit * NEAR ? "near" : "ok";
  return { limit, base, slice, total, left, mood };
}

/** "36 g left", "35 g over", "212 g used". After a slice that is not counted yet: "… after this". */
function leftWords(r: ReturnType<typeof quotaReading>, after: boolean) {
  if (r.left == null) return `${gramsText(r.total)} used`;
  const tail = after ? " after this" : "";
  return r.left < 0 ? `${gramsText(-r.left)} over${tail}` : `${gramsText(r.left)} left${tail}`;
}

export function QuotaBar({ quota, size = "m", adding = null, counted = false, label = true, className = "" }: Props) {
  const r = quotaReading(quota, adding, counted);
  const hasSlice = r.slice > 0;
  // Words about "after this" only when the slice is not counted yet.
  const after = hasSlice && !counted;
  const spoken =
    r.limit == null
      ? `Filament: ${gramsText(r.total)} used, no limit${hasSlice ? `, ${gramsText(r.slice)} of it this print` : ""}`
      : `Filament: ${whole(r.total)} of ${gramsText(r.limit)} used${hasSlice ? `, ${gramsText(r.slice)} of it this print` : ""}, ${leftWords(r, after)}`;

  const bar =
    r.limit == null ? (
      <OpenBar r={r} size={size} spoken={spoken} />
    ) : (
      <LimitBar r={{ ...r, limit: r.limit }} size={size} spoken={spoken} />
    );

  if (!label) return <div className={`min-w-0 ${className}`}>{bar}</div>;

  const tone = FILL[r.mood].text;
  const overIcon = r.mood === "over" && <PixelIcon name="warning" size={size === "l" ? 14 : 12} weight={2.6} className="flex-none" />;

  if (size === "s")
    return (
      <div className={`flex min-w-[7.5rem] items-center gap-2 ${className}`}>
        <div className="min-w-[3.5rem] flex-1">{bar}</div>
        <span aria-hidden className={`tnum flex flex-none items-center gap-1 whitespace-nowrap text-[0.78rem] font-semibold ${r.mood === "open" ? "text-quiet" : r.mood === "ok" ? "text-text" : tone}`}>
          {overIcon}
          {r.left == null ? gramsText(r.total) : r.left < 0 ? gramsText(r.left) : `${gramsText(r.left)} left`}
        </span>
      </div>
    );

  const used =
    r.limit == null ? (
      <>
        {whole(r.total)}
        <span className="text-quiet"> g used</span>
      </>
    ) : (
      <>
        {whole(r.total)}
        <span className="text-quiet"> of {gramsText(r.limit)}</span>
      </>
    );

  if (size === "m")
    return (
      <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
        <div aria-hidden className="flex items-baseline justify-between gap-3 text-[0.84rem] leading-none">
          <span className="tnum whitespace-nowrap font-semibold text-text">{used}</span>
          <span className={`tnum flex items-center gap-1 whitespace-nowrap font-semibold ${r.mood === "ok" || r.mood === "open" ? "text-quiet" : tone}`}>
            {overIcon}
            {r.limit == null ? "No limit" : leftWords(r, after)}
          </span>
        </div>
        {bar}
      </div>
    );

  return (
    <div className={`flex min-w-0 flex-col gap-2.5 ${className}`}>
      <div aria-hidden className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <span className="tnum flex items-baseline gap-1.5 whitespace-nowrap">
          <span className="font-hand text-[2.1rem] leading-none text-text">{whole(r.total)}</span>
          <span className="text-[0.95rem] font-semibold text-quiet">{r.limit == null ? "g used" : `of ${gramsText(r.limit)}`}</span>
        </span>
        <span className={`tnum flex items-center gap-1.5 whitespace-nowrap pb-0.5 text-[0.95rem] font-semibold ${r.mood === "ok" || r.mood === "open" ? "text-quiet" : tone}`}>
          {overIcon}
          {r.limit == null ? "No limit" : leftWords(r, after)}
        </span>
      </div>
      {bar}
      {hasSlice && (
        <div aria-hidden className="flex items-center gap-1.5 text-[0.8rem] text-quiet">
          <span className={`px hatch size-[11px] flex-none ${FILL[r.mood].slice} [--px-b:1.5px] [--px-c:var(--color-ink)] [--px-r:2.5px]`} />
          <span>
            This print, <span className="tnum font-semibold text-text">{gramsText(r.slice)}</span>
          </span>
        </div>
      )}
    </div>
  );
}

/** With a limit: an inked tube, filled from the left. */
function LimitBar({ r, size, spoken }: { r: ReturnType<typeof quotaReading> & { limit: number }; size: QuotaBarSize; spoken: string }) {
  const max = Math.max(1, Math.round(r.limit));
  const scale = Math.max(r.limit, r.total, 1);
  const fill = FILL[r.mood];
  const over = r.total > r.limit;
  const edge = "rounded-[6px_3px_5px_3px/3px_5px_3px_6px]";
  return (
    <div
      role="meter"
      aria-label={spoken}
      aria-valuetext={spoken}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(Math.round(r.total), max)}
      className={`px relative block w-full overflow-hidden bg-card [--px-c:var(--color-ink)] ${HEIGHT[size]} ${RADIUS[size]}`}
    >
      {/* What was used before the slice. */}
      {r.base > 0 && (
        <span
          className={`absolute inset-y-0 left-0 w-(--w) ${edge} ${fill.solid} transition-[width] duration-500 ease-out ${hasEdge(r.base, r.slice, scale) ? "border-r-2 border-ink" : ""}`}
          style={at({ "--w": pct(r.base / scale) })}
        />
      )}
      {/* The print being looked at. */}
      {r.slice > 0 && (
        <span
          className={`hatch absolute inset-y-0 left-(--at) w-(--w) ${fill.slice} transition-[left,width] duration-500 ease-out ${r.total < scale ? "border-r-2 border-ink" : ""}`}
          style={at({ "--at": pct(r.base / scale), "--w": pct(r.slice / scale) })}
        />
      )}
      {/* Past the limit: hatched, with a tick where the limit was. */}
      {over && (
        <>
          <span className="hatch pointer-events-none absolute inset-y-0 left-(--at) right-0" style={at({ "--at": pct(r.limit / scale) })} />
          <span className="pointer-events-none absolute inset-y-[-2px] left-(--at) w-[2.5px] -translate-x-1/2 bg-ink" style={at({ "--at": pct(r.limit / scale) })} />
        </>
      )}
    </div>
  );
}

/** The solid part gets an ink end only when nothing follows it and it does not reach the end. */
const hasEdge = (base: number, slice: number, scale: number) => slice <= 0 && base < scale;

/**
 * No limit: no end to reach, so no tube. A dotted pencil line that fades out
 * to the right, and a sky marker stroke along it that grows with what they
 * have used, quickly at first and then slower (half way at the default limit).
 */
function OpenBar({ r, size, spoken }: { r: ReturnType<typeof quotaReading>; size: QuotaBarSize; spoken: string }) {
  const soft = 150;
  const reach = (g: number) => (g <= 0 ? 0 : 0.04 + 0.86 * (g / (g + soft)));
  const end = reach(r.total);
  const start = reach(r.base);
  return (
    <div role="img" aria-label={spoken} className={`relative block w-full ${HEIGHT[size]}`}>
      <span aria-hidden className="absolute inset-x-0 top-1/2 -translate-y-1/2 border-t-2 border-dotted border-faint/50 [mask-image:linear-gradient(to_right,black_55%,transparent)]" />
      {r.total > 0 && (
        <span className="absolute inset-y-0 left-0 w-(--w) overflow-hidden rounded-full bg-wait shadow-[0_0_0_1.5px_var(--color-ink)] transition-[width] duration-500 ease-out" style={at({ "--w": pct(end) })}>
          {r.slice > 0 && <span className="hatch absolute inset-y-0 left-(--at) right-0 border-l-2 border-dashed border-ink/60 bg-card/55" style={at({ "--at": pct(end > 0 ? start / end : 0) })} />}
        </span>
      )}
    </div>
  );
}
