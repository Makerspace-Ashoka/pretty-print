import { PercentBar } from "@client/ui/progress";
import type { PrinterView } from "@shared/api";

export type Upload = NonNullable<NonNullable<PrinterView["live"]>["upload"]>;

/** The file going over to the printer, while it goes. Null when nothing is. */
export const uploadOf = (printer: PrinterView | null | undefined): Upload | null => printer?.live?.upload ?? null;

/** How much of the file has reached the printer: a bar, and the share in words. */
export function UploadBar({ upload, className = "" }: { upload: Upload; className?: string }) {
  const percent = Math.round(upload.fraction * 100);
  return (
    <div className={className}>
      <div className="flex items-center gap-3">
        <PercentBar percent={percent} className="flex-1" />
        <span className="tnum w-12 text-right font-hand text-[1.35rem] leading-none">{percent}%</span>
      </div>
      <p className="m-0 mt-1.5 text-[0.8rem] text-quiet">{percent >= 100 ? "All there. Waiting for the printer to start it." : "Sending the file to the printer."}</p>
    </div>
  );
}
