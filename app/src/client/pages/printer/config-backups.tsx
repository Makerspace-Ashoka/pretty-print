import { useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";

import { useBackups, useDeleteBackup, useRestoreBackup, useRestorePreview, useTakeBackup } from "@client/lib/api";
import { Tag } from "@client/ui/badge";
import { Button, IconButton } from "@client/ui/button";
import { buddyBin, cheerBuddy, sadBuddy, useReducedMotion } from "@client/ui/creature";
import { Dialog } from "@client/ui/overlay";
import { PixelIcon } from "@client/ui/pixel/icons";
import { Skeleton } from "@client/ui/surface";
import { useToast } from "@client/ui/toast";
import type { PrinterView } from "@shared/api";
import { formatBytes } from "@shared/format";
import type { BackupView } from "@shared/printer-backups";

/*
 * Klipper config backups, on a Moonraker printer's page under LAN details.
 * Kept calm: the newest few rows, each with only Restore and a bin; the rest
 * behind a fold. Nothing here toasts on success: the row arriving, leaving or
 * getting its "Restored" tag says it.
 */

const SHOWN = 3;

const Heading = ({ children }: { children: string }) => <h3 className="m-0 text-[0.78rem] font-semibold uppercase tracking-[0.06em] text-faint">{children}</h3>;

/** "27 Dec 2026, 14:05" */
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** "27 Dec" */
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

export function ConfigBackups({ printer }: { printer: PrinterView }) {
  const code = printer.code;
  const toast = useToast();
  const reduced = useReducedMotion();
  const backups = useBackups(code);
  const take = useTakeBackup();
  const remove = useDeleteBackup();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<BackupView | null>(null);
  const [restoring, setRestoring] = useState<BackupView | null>(null);
  const list = useRef<HTMLUListElement>(null);

  const all = backups.data ?? [];
  const shown = open ? all : all.slice(0, SHOWN);
  const older = all.length - SHOWN;

  const backUp = () => take.mutate(code, { onError: (e) => toast.oops(e) });

  /** Yes in the delete dialog: once it has gone, a copy of the row flies into the buddy's bin and the row leaves. */
  const confirmDelete = (backup: BackupView) => {
    setDeleting(null);
    window.setTimeout(
      () => {
        const ghost = rowGhost(list.current, backup.id);
        if (ghost) buddyBin([ghost]);
        remove.mutate({ code, id: backup.id }, { onError: (e) => toast.oops(e) });
      },
      reduced ? 0 : 160,
    );
  };

  return (
    <section aria-label="Klipper config" className="flex flex-col gap-3 border-t border-rule pt-4">
      <div className="flex items-center justify-between gap-3">
        <Heading>Klipper config</Heading>
        <Button size="s" icon="copy" busy={take.isPending && "Backing up"} onClick={backUp}>
          Back up now
        </Button>
      </div>

      {backups.isPending ? (
        <Skeleton className="h-11" />
      ) : backups.error ? (
        <p className="m-0 text-[0.9rem] text-quiet">{backups.error.message}</p>
      ) : all.length === 0 ? (
        <p className="m-0 text-[0.9rem] text-quiet">Keeps a copy of printer.cfg and the rest of its config folder here.</p>
      ) : (
        <>
          <ul ref={list} className="m-0 flex list-none flex-col p-0">
            <AnimatePresence initial={false} mode="popLayout">
              {shown.map((b) => (
                <motion.li
                  key={b.id}
                  data-backup={b.id}
                  layout={!reduced}
                  initial={reduced ? false : { opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, transition: { duration: 0.1 } }}
                  transition={{ type: "spring", stiffness: 380, damping: 34 }}
                  className="flex items-center gap-2 py-1.5"
                >
                  <Row backup={b} />
                  <Button size="s" kind="ghost" icon="undo" onClick={() => setRestoring(b)}>
                    Restore
                  </Button>
                  <IconButton size="s" icon="trash" label={`Delete the backup from ${when(b.createdAt)}`} onClick={() => setDeleting(b)} />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
          {older > 0 && (
            <div>
              <Button size="s" kind="ghost" trail={open ? "up" : "down"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                {open ? "Show fewer" : `Show ${older} older`}
              </Button>
            </div>
          )}
        </>
      )}

      <DeleteDialog backup={deleting} onClose={() => setDeleting(null)} onYes={confirmDelete} />
      <RestoreDialog code={code} backup={restoring} onClose={() => setRestoring(null)} />
    </section>
  );
}

/** The date, and under it what it holds and who took it. This part is what flies into the bin. */
function Row({ backup }: { backup: BackupView }) {
  const files = backup.files === 1 ? "1 file" : `${backup.files} files`;
  return (
    <div data-ghost className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="tnum font-semibold">{when(backup.createdAt)}</span>
        {backup.kind === "before-restore" && <Tag>Before restore</Tag>}
        {backup.restoredAt && <Tag tone="link">Restored {day(backup.restoredAt)}</Tag>}
      </div>
      <div className="text-[0.84rem] text-faint" title={formatBytes(backup.bytes)}>
        {files}
        {backup.createdByName && ` · by ${backup.createdByName}`}
      </div>
    </div>
  );
}

/** A loose copy of a backup's row where it stands on screen, for the buddy to catch. */
function rowGhost(box: HTMLElement | null, id: string): { node: HTMLElement; rect: DOMRect } | null {
  const face = box?.querySelector<HTMLElement>(`[data-backup="${CSS.escape(id)}"] [data-ghost]`);
  if (!face) return null;
  const rect = face.getBoundingClientRect();
  if (rect.height === 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) return null;
  const node = face.cloneNode(true) as HTMLElement;
  node.removeAttribute("data-ghost");
  node.setAttribute("aria-hidden", "true");
  Object.assign(node.style, { width: `${rect.width}px`, height: `${rect.height}px`, boxSizing: "border-box", pointerEvents: "none", margin: "0", background: "var(--color-card)" });
  return { node, rect };
}

/** Holds on to the last backup while the dialog plays its closing animation, so its words do not change as it goes. */
function useLast(backup: BackupView | null) {
  const last = useRef(backup);
  if (backup) last.current = backup;
  return last.current;
}

function DeleteDialog({ backup, onClose, onYes }: { backup: BackupView | null; onClose: () => void; onYes: (backup: BackupView) => void }) {
  const shown = useLast(backup);
  return (
    <Dialog
      open={Boolean(backup)}
      onClose={onClose}
      title={`Delete the backup from ${shown ? day(shown.createdAt) : ""}?`}
      footer={
        <>
          <Button onClick={onClose} autoFocus>
            Keep it
          </Button>
          <Button kind="danger" icon="trash" onClick={() => backup && onYes(backup)}>
            Delete
          </Button>
        </>
      }
    >
      <p className="m-0 text-quiet">Once it is gone it cannot be brought back, so keep the ones you might reach for after something breaks.</p>
    </Dialog>
  );
}

/** "printer.cfg", "printer.cfg and macros.cfg", "printer.cfg, macros.cfg and 3 more". */
const File = ({ children }: { children: string }) => <span className="break-all font-mono text-[0.88rem] text-text">{children}</span>;

function Names({ paths }: { paths: string[] }) {
  const [a, b, c] = paths;
  if (!a) return null;
  if (!b) return <File>{a}</File>;
  if (!c) {
    return (
      <>
        <File>{a}</File> and <File>{b}</File>
      </>
    );
  }
  return (
    <>
      <File>{a}</File>, <File>{b}</File> and {paths.length - 2} more
    </>
  );
}

function RestoreDialog({ code, backup, onClose }: { code: string; backup: BackupView | null; onClose: () => void }) {
  const toast = useToast();
  const shown = useLast(backup);
  const preview = useRestorePreview(code, backup?.id ?? "", Boolean(backup));
  const restore = useRestoreBackup();
  const p = preview.data;
  const ready = Boolean(p && !p.blocked && p.changed.length > 0);

  const go = () => {
    if (!backup) return;
    restore.mutate(
      { code, id: backup.id },
      {
        onSuccess: () => {
          onClose();
          cheerBuddy();
        },
        onError: (e) => {
          sadBuddy();
          toast.oops(e);
        },
      },
    );
  };

  return (
    <Dialog
      open={Boolean(backup)}
      onClose={onClose}
      top
      title={`Restore the backup from ${shown ? day(shown.createdAt) : ""}?`}
      footer={
        <>
          <Button onClick={onClose} autoFocus>
            Keep it as is
          </Button>
          <Button kind="main" icon="undo" disabled={!ready} busy={restore.isPending && "Restoring"} onClick={go}>
            Restore
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-quiet">
        {preview.isFetching && !p ? (
          <p className="m-0 flex items-center gap-2">
            <PixelIcon name="hourglass" size={14} className="flex-none" />
            Asking the printer what differs…
          </p>
        ) : preview.error ? (
          <p className="m-0 font-semibold text-back-deep">{preview.error.message}</p>
        ) : p ? (
          <>
            {p.blocked && (
              <p className="m-0 flex items-start gap-2 font-semibold text-back-deep">
                <PixelIcon name="warning" size={16} className="mt-0.5 flex-none" />
                {p.blocked}
              </p>
            )}
            {p.changed.length === 0 ? (
              <p className="m-0">Nothing differs: the printer already has this config.</p>
            ) : (
              <>
                <p className="m-0">
                  <Names paths={p.changed} /> {p.changed.length === 1 ? "differs" : "differ"} from the printer now.
                </p>
                <p className="m-0 text-[0.9rem]">The printer&apos;s config as it is now is backed up first, then Klipper does a firmware restart to load this one.</p>
              </>
            )}
            {p.readOnly > 0 && <p className="m-0 text-[0.84rem] text-faint">{p.readOnly === 1 ? "1 read-only file is" : `${p.readOnly} read-only files are`} left as they are.</p>}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
