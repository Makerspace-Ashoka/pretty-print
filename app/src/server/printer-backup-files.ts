import { createHash } from "node:crypto";

import { BACKUP_MAX_FILE, BACKUP_MAX_TOTAL } from "@shared/printer-backups";

/** The pure parts of the config backups: what to keep, what is safe, what differs. */

export type BackupFile = { path: string; size: number; sha256: string };

/** Klipper's own dated copies of printer.cfg ("printer-20261227_140501.cfg"), in any folder. */
const AUTOSAVE_RE = /(^|\/)printer-\d{8}_\d{6}\.cfg$/;

export const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A path inside the config folder: relative, with real names only. */
export function safeRelative(p: string): boolean {
  if (typeof p !== "string" || !p || p.startsWith("/") || p.includes("\\") || p.includes("\0")) return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/** Whether one listed file is worth keeping: a safe path, not an autosave copy, not too big. */
export function shouldKeep(file: { path: string; size: number }): boolean {
  return safeRelative(file.path) && !AUTOSAVE_RE.test(file.path) && file.size >= 0 && file.size <= BACKUP_MAX_FILE;
}

/** The files to copy, in order, stopping before the total would pass its cap. */
export function chooseFiles<T extends { path: string; size: number }>(listed: T[]): T[] {
  const out: T[] = [];
  let total = 0;
  for (const file of listed) {
    if (!shouldKeep(file)) continue;
    if (total + file.size > BACKUP_MAX_TOTAL) break;
    total += file.size;
    out.push(file);
  }
  return out;
}

/** What differs between a backup and the printer now: `current` maps a path to its hash and whether we may write it; a path missing there is missing on the printer. */
export function diffFiles(backup: BackupFile[], current: Map<string, { sha256: string; writable: boolean }>): { changed: string[]; readOnly: number } {
  const changed: string[] = [];
  let readOnly = 0;
  for (const file of backup) {
    const now = current.get(file.path);
    if (now && !now.writable) readOnly++;
    else if (!now || now.sha256 !== file.sha256) changed.push(file.path);
  }
  return { changed, readOnly };
}

/** Why a restore cannot happen now, or null. */
export function restoreBlock(state: { connection: string; gcodeState: string | null } | null): string | null {
  if (!state || state.connection !== "online") return "The printer is not connected right now.";
  if (["RUNNING", "PREPARE", "PAUSE"].includes(state.gcodeState ?? "")) return "It is printing: restore once it is done.";
  return null;
}
