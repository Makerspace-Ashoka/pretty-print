import type { PlateStatus } from "./status";

/** A send this recent may still be uploading, or starting: the printer need not say so yet. */
const SEND_GRACE_MS = 10 * 60_000;
/** What a printer reports while it has nothing on. */
const NOTHING_ON = new Set(["IDLE", "FINISH", "FAILED"]);

/**
 * Whether a plate that says it is sending or printing really is on its printer, by what the printer reports:
 *   on       the printer runs it, or it was sent a moment ago
 *   off      the printer answers, and has nothing on or runs another print
 *   unknown  the printer does not say (not connected, not answering, or no report yet)
 */
export function stillOn(
  plate: { status: PlateStatus; taskName: string | null; sentAt: Date | null },
  live: { connection: string; gcodeState: string | null; subtask: string | null } | null | undefined,
  now = Date.now(),
): "on" | "off" | "unknown" {
  if (plate.status !== "sending" && plate.status !== "printing") return "off";
  if (plate.status === "sending" && plate.sentAt && now - plate.sentAt.getTime() < SEND_GRACE_MS) return "on";
  if (!live || live.connection !== "online" || !live.gcodeState) return "unknown";
  if (NOTHING_ON.has(live.gcodeState)) return "off";
  // Busy. Marked as printing by hand, or no name reported: it may well be this one.
  if (!plate.taskName || !live.subtask) return "unknown";
  return live.subtask === plate.taskName ? "on" : "off";
}
