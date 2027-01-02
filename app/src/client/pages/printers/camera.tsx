import { Dialog as Base } from "radix-ui";
import { useEffect, useRef, useState } from "react";

import { cameraUrl, checkCamera, checkPlateCamera, plateCameraUrl } from "@client/lib/api";
import { Badge } from "@client/ui/badge";
import { Button } from "@client/ui/button";
import { PixelIcon } from "@client/ui/pixel/icons";
import type { PrinterView } from "@shared/api";

type Step = { step: "off" } | { step: "connecting" } | { step: "live" } | { step: "failed"; message: string };

/**
 * The printer's camera, over its drawing: a "Watch live" button, then the
 * feed until someone stops it. The server is asked first, so a camera that
 * can't be shown says why (an <img> can't read an error).
 */
export function LiveCamera({
  printer,
  request = 0,
  plate,
  poster = false,
}: {
  printer: Pick<PrinterView, "code" | "name">;
  /** Goes up each time something else (the right-click menu) asks to start watching. */
  request?: number;
  /** Watch through this plate (while it prints) rather than the printer itself: makers may do that for their own print. */
  plate?: string;
  /** Stopped, fill the box with a quiet poster and a play button, instead of a button in the corner over a drawing. */
  poster?: boolean;
}) {
  const [state, setState] = useState<Step>({ step: "off" });
  const [take, setTake] = useState(0);
  const start = () => {
    setTake((n) => n + 1);
    setState({ step: "connecting" });
  };
  const stop = () => setState({ step: "off" });
  const [big, setBig] = useState(false);
  useEffect(() => {
    if (state.step !== "live") setBig(false);
  }, [state.step]);
  const broken = () => setState({ step: "failed", message: "The camera stopped sending pictures." });
  const src = plate ? plateCameraUrl(plate, take) : cameraUrl(printer.code, take);
  useEffect(() => {
    if (request > 0) start();
    // Only when asked again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  useEffect(() => {
    if (state.step !== "connecting") return;
    const controller = new AbortController();
    (plate ? checkPlateCamera(plate, controller.signal) : checkCamera(printer.code, controller.signal))
      .then(() => setState({ step: "live" }))
      .catch((error: Error) => {
        if (error.name !== "AbortError") setState({ step: "failed", message: error.message });
      });
    return () => controller.abort();
  }, [state.step, take, printer.code, plate]);

  if (state.step === "off" && poster) {
    return (
      <div className="squared absolute inset-0 grid place-items-center bg-well p-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="px grid size-11 place-items-center bg-card text-quiet [--px-c:var(--color-rule)]">
            <PixelIcon name="eye" size={20} />
          </span>
          <p className="m-0 max-w-[16rem] text-[0.88rem] leading-snug text-quiet">See it on the {printer.name}'s bed through its camera.</p>
          <Button size="s" icon="play" onClick={start}>
            Watch live
          </Button>
        </div>
      </div>
    );
  }

  if (state.step === "off") {
    return (
      <div className="absolute right-3 top-3 z-10">
        <Button size="s" icon="play" onClick={start}>
          Watch live
        </Button>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 z-10" aria-live="polite">
      {state.step === "live" ? (
        // One stream at a time: the small one lets go while the big one shows.
        big ? (
          <div className="size-full bg-black" />
        ) : (
          <Feed src={src} name={printer.name} onBroken={broken} />
        )
      ) : state.step === "connecting" ? (
        <div className="grid size-full place-items-center bg-black/55">
          <span className="px inline-flex items-center gap-2 bg-card px-3 py-2 text-[0.9rem] font-semibold [--px-c:var(--color-rule)]">
            <PixelIcon name="eye" size={16} className="motion-safe:animate-[pp-wiggle_900ms_ease-in-out_infinite]" />
            Connecting to the camera
          </span>
        </div>
      ) : (
        <div className="grid size-full place-items-center bg-black/60 p-5">
          <div className="px flex max-w-sm gap-3 bg-card p-4 [--px-c:var(--color-rule)]">
            <PixelIcon name="warning" size={18} className="mt-px flex-none text-back-deep" />
            <div className="min-w-0 text-[0.88rem] leading-snug">
              <div className="font-bold">Can't show the camera</div>
              <p className="mb-0 mt-0.5 text-quiet">{state.message}</p>
              <div className="mt-3">
                <Button size="s" icon="refresh" onClick={start}>
                  Try again
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
      <div className="absolute inset-x-3 top-3 flex items-start justify-between gap-2">
        {state.step === "live" ? (
          <Badge tone="run" icon="eye" live>
            Live
          </Badge>
        ) : (
          <span />
        )}
        <Button size="s" icon={state.step === "failed" ? "x" : "stop"} onClick={stop}>
          {state.step === "failed" ? "Close" : "Stop"}
        </Button>
      </div>
      {state.step === "live" && (
        <>
          <BareIcon icon="expand" label="Bigger camera" onClick={() => setBig(true)} className="absolute bottom-2 right-2" />
          <BigCamera open={big} onClose={() => setBig(false)} src={src} name={printer.name} onBroken={broken} />
        </>
      )}
    </div>
  );
}

/** An icon alone over the pictures: white with a dark edge, so it reads on any feed. */
function BareIcon({ icon, label, onClick, className = "" }: { icon: "expand"; label: string; onClick?: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`grid size-9 cursor-pointer place-items-center border-0 bg-transparent p-0 text-white opacity-85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] transition-opacity hover:opacity-100 focus-visible:opacity-100 ${className}`}
    >
      <PixelIcon name={icon} size={22} className="wiggle" />
    </button>
  );
}

/**
 * The feed as big as the window allows, over everything, with a cross to close it (and Esc). The frame around
 * the picture shrinks to the picture itself, so the cross always sits on its top-right corner, never out on the black.
 */
function BigCamera({ open, onClose, src, name, onBroken }: { open: boolean; onClose: () => void; src: string; name: string; onBroken: () => void }) {
  // Esc closes it, whatever else on the page listens for Esc.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  return (
    <Base.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Base.Portal>
        <Base.Overlay className="fixed inset-0 z-50 bg-black/85" />
        <Base.Content aria-describedby={undefined} className="fixed inset-0 z-50 grid place-items-center p-3 outline-none sm:p-8" onClick={(e) => e.target === e.currentTarget && onClose()}>
          <Base.Title className="sr-only">{`${name} camera`}</Base.Title>
          <div className="relative max-h-full max-w-full">
            <Feed src={src} name={name} onBroken={onBroken} className="block max-h-[calc(100dvh-1.5rem)] max-w-full object-contain sm:max-h-[calc(100dvh-4rem)]" />
            <button
              type="button"
              aria-label="Close"
              title="Close (Esc)"
              onClick={onClose}
              className="absolute right-2 top-2 grid size-10 cursor-pointer place-items-center rounded-full border-2 border-white bg-black/70 p-0 text-white shadow-[0_2px_8px_rgba(0,0,0,0.6)] transition-colors hover:bg-black/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <PixelIcon name="x" size={20} />
            </button>
          </div>
        </Base.Content>
      </Base.Portal>
    </Base.Root>
  );
}

/** The pictures themselves. Letting go of the address on the way out ends the stream at once; removing the <img> alone may not. */
function Feed({ src, name, onBroken, className = "size-full bg-black object-contain" }: { src: string; name: string; onBroken: () => void; className?: string }) {
  const ref = useRef<HTMLImageElement>(null);
  const leaving = useRef(false);
  useEffect(() => {
    const img = ref.current;
    leaving.current = false;
    return () => {
      leaving.current = true;
      if (img) img.src = "data:,";
    };
  }, [src]);
  return (
    <img
      ref={ref}
      src={src}
      alt={`Live camera of ${name}`}
      draggable={false}
      onError={() => !leaving.current && onBroken()}
      className={className}
    />
  );
}
