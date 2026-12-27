import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { desc, eq } from "drizzle-orm";

import { db } from "@server/db";
import { printerBackups, users, type Printer } from "@server/db/schema";
import { HttpError, notFound } from "@server/http";
import { linkKindOf } from "@server/links/config";
import { getLink } from "@server/links/monitor";
import { MoonrakerLink } from "@server/links/moonraker";
import { DATA_DIR } from "@server/storage";
import { chooseFiles, diffFiles, restoreBlock, safeRelative, sha256Of, shouldKeep, type BackupFile } from "@server/printer-backup-files";
import { BACKUP_MAX_FILE, type BackupKind, type BackupView, type RestorePreview, type RestoreResult } from "@shared/printer-backups";

/**
 * Klipper config backups: the printer's config folder, copied under
 * DATA_DIR/printer-backups/<backup id>/ with its folders kept, and put back on
 * request. Only Moonraker printers have one.
 */

export { chooseFiles, diffFiles, restoreBlock, safeRelative, sha256Of, shouldKeep, type BackupFile };

const ROOT = path.join(DATA_DIR, "printer-backups");

const folderOf = (id: string) => path.join(ROOT, id);

/** A file's place inside a backup's folder, refusing anything that would land outside it. */
function inside(id: string, relative: string): string {
  const root = folderOf(id);
  const full = path.resolve(root, relative);
  if (!safeRelative(relative) || !full.startsWith(root + path.sep)) throw new Error("Path escapes the backup folder");
  return full;
}

/** The printer's Moonraker link, or a refusal in words. */
function moonrakerOf(printer: Printer): MoonrakerLink {
  if (linkKindOf(printer) !== "moonraker") throw new HttpError(409, "Klipper backups are for Klipper printers.");
  const link = getLink(printer.id);
  if (!(link instanceof MoonrakerLink)) throw new HttpError(409, "The printer is not connected right now.");
  return link;
}

const reach = (error: unknown) => new HttpError(502, error instanceof Error ? error.message : "The printer could not be reached.");

async function viewOf(row: typeof printerBackups.$inferSelect, name: string | null): Promise<BackupView> {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    createdByName: name,
    kind: row.kind === "before-restore" ? "before-restore" : "manual",
    files: row.files.length,
    bytes: row.bytes,
    restoredAt: row.restoredAt?.toISOString() ?? null,
  };
}

/** Copy the printer's config folder into a new backup. */
export async function take(printer: Printer, userId: string | null, kind: BackupKind): Promise<BackupView> {
  const link = moonrakerOf(printer);
  const backupId = randomUUID();
  const kept: BackupFile[] = [];
  try {
    const listed = chooseFiles(await link.listConfig());
    for (const file of listed) {
      const bytes = await link.readConfigFile(file.path);
      // The printer may have changed the file since the list: the real size is what counts.
      if (bytes.length > BACKUP_MAX_FILE) continue;
      const full = inside(backupId, file.path);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, bytes);
      kept.push({ path: file.path, size: bytes.length, sha256: sha256Of(bytes) });
    }
  } catch (error) {
    fs.rmSync(folderOf(backupId), { recursive: true, force: true });
    throw error instanceof HttpError ? error : reach(error);
  }
  if (kept.length === 0) {
    fs.rmSync(folderOf(backupId), { recursive: true, force: true });
    throw new HttpError(502, "The printer has no config files to keep.");
  }
  const bytes = kept.reduce((sum, f) => sum + f.size, 0);
  const [row] = await db.insert(printerBackups).values({ id: backupId, printerId: printer.id, kind, files: kept, bytes, createdBy: userId }).returning();
  const [who] = userId ? await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1) : [];
  return viewOf(row!, who?.name ?? null);
}

/** A printer's backups, newest first. */
export async function list(printerId: string): Promise<BackupView[]> {
  const rows = await db
    .select({ row: printerBackups, name: users.name })
    .from(printerBackups)
    .leftJoin(users, eq(users.id, printerBackups.createdBy))
    .where(eq(printerBackups.printerId, printerId))
    .orderBy(desc(printerBackups.createdAt));
  return Promise.all(rows.map((r) => viewOf(r.row, r.name)));
}

async function backupOf(printer: Printer, backupId: string) {
  const [row] = await db.select().from(printerBackups).where(eq(printerBackups.id, backupId)).limit(1);
  if (!row || row.printerId !== printer.id) throw notFound();
  return row;
}

/** Ask the printer about each file in the backup and compare. */
async function compare(link: MoonrakerLink, files: BackupFile[]) {
  let listed: Awaited<ReturnType<MoonrakerLink["listConfig"]>>;
  try {
    listed = await link.listConfig();
  } catch (error) {
    throw reach(error);
  }
  const byPath = new Map(listed.map((f) => [f.path, f]));
  const current = new Map<string, { sha256: string; writable: boolean }>();
  for (const file of files) {
    const there = byPath.get(file.path);
    if (!there) continue;
    const writable = there.permissions.includes("w");
    // A file we will not write needs no reading.
    if (!writable) {
      current.set(file.path, { sha256: "", writable });
      continue;
    }
    try {
      current.set(file.path, { sha256: sha256Of(await link.readConfigFile(file.path)), writable });
    } catch (error) {
      throw reach(error);
    }
  }
  return diffFiles(files, current);
}

/** What a restore would do, asked of the printer just now. */
export async function preview(printer: Printer, backupId: string): Promise<RestorePreview> {
  const row = await backupOf(printer, backupId);
  const link = moonrakerOf(printer);
  const blocked = restoreBlock(link.state);
  if (blocked) return { changed: [], readOnly: 0, blocked };
  return { ...(await compare(link, row.files)), blocked: null };
}

/** Put a backup back: a safety backup first, then only the files that differ, then Klipper (and Moonraker, if its own file changed) restarts. */
export async function restore(printer: Printer, userId: string | null, backupId: string): Promise<RestoreResult> {
  const row = await backupOf(printer, backupId);
  const link = moonrakerOf(printer);
  const blocked = restoreBlock(link.state);
  if (blocked) throw new HttpError(409, blocked);
  const { changed } = await compare(link, row.files);
  if (changed.length === 0) throw new HttpError(409, "The printer already has these files.");
  const safety = await take(printer, userId, "before-restore");
  try {
    for (const file of changed) await link.writeConfigFile(file, fs.readFileSync(inside(backupId, file)));
  } catch (error) {
    throw new HttpError(502, `Restore stopped part way (${reach(error).message}) The copy taken just before is in the list.`);
  }
  await db.update(printerBackups).set({ restoredAt: new Date() }).where(eq(printerBackups.id, backupId));
  try {
    await link.restartKlipper();
  } catch (error) {
    throw new HttpError(502, `The files are back, but Klipper would not restart: ${reach(error).message}`);
  }
  // Moonraker drops the connection as it goes; that is expected.
  if (changed.some((p) => p === "moonraker.conf")) await link.restartMoonraker().catch(() => {});
  return { restored: changed.length, safety };
}

/** Delete one backup and its files. */
export async function remove(printer: Printer, backupId: string): Promise<void> {
  const row = await backupOf(printer, backupId);
  await db.delete(printerBackups).where(eq(printerBackups.id, row.id));
  fs.rmSync(folderOf(row.id), { recursive: true, force: true });
}

/** Delete every backup folder of a printer that is being removed for good (its rows go with it). */
export async function removeAllFor(printerId: string): Promise<void> {
  const rows = await db.select({ id: printerBackups.id }).from(printerBackups).where(eq(printerBackups.printerId, printerId));
  for (const r of rows) fs.rmSync(folderOf(r.id), { recursive: true, force: true });
}
