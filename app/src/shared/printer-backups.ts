/*
 * Klipper config backups: copies of a Moonraker printer's config folder,
 * kept by the portal, that can be put back on the printer.
 *
 *   GET    /api/printers/:code/backups              → BackupView[] (newest first)
 *   POST   /api/printers/:code/backups              → BackupView (a new manual backup)
 *   DELETE /api/printers/:code/backups/:id          → { ok: true }
 *   GET    /api/printers/:code/backups/:id/preview  → RestorePreview
 *   POST   /api/printers/:code/backups/:id/restore  → RestoreResult
 *
 * Admins only. Refusals come back as the app's usual HttpError messages.
 */

export type BackupKind = "manual" | "before-restore";

export type BackupView = {
  id: string;
  /** ISO time it was taken. */
  createdAt: string;
  /** Who took it (for "before-restore", who restored); null when that account is gone. */
  createdByName: string | null;
  kind: BackupKind;
  /** How many files it holds, and their total size. */
  files: number;
  bytes: number;
  /** ISO time it was last put back on the printer, if ever. */
  restoredAt: string | null;
};

/** What a restore of this backup would do, asked of the printer just now. */
export type RestorePreview = {
  /** Config paths (relative to the config folder) whose contents differ from the printer's now, or are missing there. */
  changed: string[];
  /** Files in the backup the printer will not let us write, left alone. */
  readOnly: number;
  /** Why a restore cannot happen now (printing, paused, not connected), else null. */
  blocked: string | null;
};

export type RestoreResult = {
  /** How many files were written. */
  restored: number;
  /** The automatic backup taken just before. */
  safety: BackupView;
};

/** Files bigger than this are not backed up; nor is more than BACKUP_MAX_TOTAL in all. */
export const BACKUP_MAX_FILE = 2 * 1024 * 1024;
export const BACKUP_MAX_TOTAL = 20 * 1024 * 1024;
