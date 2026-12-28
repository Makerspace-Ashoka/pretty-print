import { useState } from "react";

import { useLight, usePrinterControl } from "@client/lib/api";
import { Button } from "@client/ui/button";
import { Dialog } from "@client/ui/overlay";
import type { IconName } from "@client/ui/pixel/icons";
import { useToast } from "@client/ui/toast";
import type { PrinterView } from "@shared/api";
import { controlProblem, controlsShown, lightProblem, type PrinterAction } from "@shared/printer-controls";

import { SkipObjectsButton } from "./skip-objects";

const LOOK: Record<PrinterAction, { icon: IconName; label: string; busy: string }> = {
  home: { icon: "nozzle", label: "Home", busy: "Homing" },
  pause: { icon: "pause", label: "Pause", busy: "Pausing" },
  resume: { icon: "play", label: "Resume", busy: "Resuming" },
  stop: { icon: "stop", label: "Cancel print", busy: "Cancelling" },
  estop: { icon: "zap", label: "E-stop", busy: "Stopping" },
  restart: { icon: "refresh", label: "Restart firmware", busy: "Restarting" },
};

/**
 * The printer's own buttons, for whatever it is running (a print from
 * Bambu Studio too): Pause or Resume, Cancel and Skip objects while printing. (The
 * move, heat and filament controls are their own section, in toolhead.tsx.)
 * A button that can't be used says why when you point at it.
 */
export function PrinterControls({
  printer,
  plateCode,
}: {
  printer: PrinterView;
  /** Our plate on its bed, if it is one. */ plateCode?: string | null;
}) {
  const control = usePrinterControl();
  const toast = useToast();
  const [cancelling, setCancelling] = useState(false);
  const shown = (printer.configured ? controlsShown(printer.live) : []).filter((action) => action !== "home" && action !== "estop" && action !== "restart");
  if (shown.length === 0) return null;

  const busy = control.isPending ? control.variables?.action : null;
  const run = async (action: PrinterAction) => {
    try {
      const { plate } = await control.mutateAsync({ code: printer.code, action });
      setCancelling(false);
      toast.say(
        {
          home: `${printer.name} is heading home.`,
          pause: `Pausing the print on ${printer.name}.`,
          resume: `${printer.name} is carrying on.`,
          stop: `Cancelled the print on ${printer.name}.${plate ? ` ${plate} is ready to print again.` : ""}`,
          estop: `Emergency stop sent to ${printer.name}.`,
          restart: `Restarting the firmware on ${printer.name}.`,
        }[action],
      );
    } catch (error) {
      toast.oops(error);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {shown.map((action) => {
        const problem = controlProblem(action, printer);
        const look = LOOK[action];
        return (
          <Button
            key={action}
            size="s"
            kind={action === "stop" ? "danger" : "plain"}
            icon={look.icon}
            disabled={problem !== null || (busy !== null && busy !== undefined && busy !== action)}
            busy={busy === action && look.busy}
            title={problem ?? undefined}
            onClick={() => (action === "stop" ? setCancelling(true) : void run(action))}
          >
            {look.label}
          </Button>
        );
      })}
      {/* While a print is on (paused too): skip the objects that went wrong. */}
      {shown.includes("stop") && <SkipObjectsButton printer={printer} />}
      <Dialog
        open={cancelling}
        onClose={() => setCancelling(false)}
        title={`Cancel the print on ${printer.name}?`}
        footer={
          <>
            <Button onClick={() => setCancelling(false)}>Keep printing</Button>
            <Button kind="danger" icon="stop" busy={busy === "stop" && LOOK.stop.busy} onClick={() => void run("stop")}>
              Cancel print
            </Button>
          </>
        }
      >
        <p className="m-0 text-quiet">
          It can't be resumed.
          {plateCode && (
            <>
              {" "}
              <span className="font-mono">{plateCode}</span> goes back to ready.
            </>
          )}
        </p>
      </Dialog>
    </div>
  );
}

/** The printer's light: yellow while it is on. Not there on a printer with no light to switch from here. */
export function LightButton({ printer }: { printer: PrinterView }) {
  const light = useLight();
  const toast = useToast();
  const on = printer.live?.light;
  if (on === undefined) return null;
  const problem = lightProblem(printer);
  return (
    <Button
      size="s"
      icon={on ? "bulb-on" : "bulb"}
      disabled={problem !== null}
      title={problem ?? (on === null ? `${printer.name} has not said if its light is on. Click to turn it on.` : `Turn the light ${on ? "off" : "on"}`)}
      aria-label={`Light on ${printer.name}`}
      aria-pressed={on ?? undefined}
      onClick={() => light.mutate({ code: printer.code, input: { on: !on } }, { onError: (error) => toast.oops(error) })}
      className={on && !problem ? "marker-fill !bg-flame !text-on-marker hover:!bg-flame-2" : ""}
    >
      {on === null ? "Light" : on ? "Light on" : "Light off"}
    </Button>
  );
}

/**
 * The emergency stop, as Fluidd has it: one red button, no question asked,
 * whatever the printer is doing. On Klipper it shuts the firmware down, so
 * it then offers to restart it. Bambu and Prusa printers have no true
 * emergency stop over the network: there it stops the print, heaters and
 * motors off (Bambu) or stops the job (Prusa).
 */
export function EStop({ printer, size = "s", className = "" }: { printer: PrinterView; size?: "s" | "m"; className?: string }) {
  const control = usePrinterControl();
  const toast = useToast();
  if (!printer.configured || printer.live?.connection !== "online") return null;
  const down = printer.live.firmwareDown === true;
  const action: PrinterAction = down ? "restart" : "estop";
  const look = LOOK[action];
  const problem = controlProblem(action, printer);
  const run = async () => {
    try {
      await control.mutateAsync({ code: printer.code, action });
      toast.say(down ? `Restarting the firmware on ${printer.name}.` : `Emergency stop sent to ${printer.name}.`);
    } catch (error) {
      toast.oops(error);
    }
  };
  const what =
    printer.link === "moonraker"
      ? "Klipper's emergency stop: heaters and motors off at once. The firmware then needs a restart."
      : printer.link === "prusalink"
        ? "Stops the running job (PrusaLink has no true emergency stop)."
        : "Stops the print, then turns the heaters and motors off.";
  return (
    <Button
      size={size}
      kind={down ? "plain" : "danger"}
      icon={look.icon}
      className={className}
      disabled={problem !== null || control.isPending}
      busy={control.isPending && look.busy}
      title={problem ?? (down ? "Klipper is shut down. Restart its firmware." : `Emergency stop ${printer.name}. ${what}`)}
      aria-label={down ? `Restart the firmware on ${printer.name}` : `Emergency stop ${printer.name}`}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        void run();
      }}
    >
      {look.label}
    </Button>
  );
}
