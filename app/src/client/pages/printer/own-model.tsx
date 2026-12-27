import { Suspense, lazy, useEffect, useRef, useState } from "react";

import { uploadFile } from "@client/lib/api";
import { Button, IconButton } from "@client/ui/button";
import { PixelIcon } from "@client/ui/pixel/icons";
import { PercentBar } from "@client/ui/progress";
import { Skeleton } from "@client/ui/surface";
import type { Upload } from "@shared/api";
import type { PrinterBed } from "@shared/geometry/printers";

import { DropError, useWindowDrop } from "../print/drop-zone";
import { formatOf } from "../print/words";
import { fitWords, type OwnPlacement } from "./calibrate-logic";

/*
 * "Upload a model" in the calibrate box: pick or drop one STL or 3MF, and it
 * goes up at once; then it stands on the printer's bed to be laid down,
 * turned and sized (the 3D part loads only then). It is never a plate.
 */

const OwnModelView = lazy(() => import("./own-model-view"));

/** How tall the bed view is, px. */
const VIEW = 330;

/** The file: going up (`upload` null, `fraction` so far), then up. */
export type OwnFile = { name: string; fraction: number; upload: Upload | null };

/** The one file of an "own-model" test: it starts going up the moment it is picked. */
export function useOwnUpload() {
  const [file, setFile] = useState<OwnFile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const control = useRef<AbortController | null>(null);
  useEffect(() => () => control.current?.abort(), []);

  const choose = (picked: File) => {
    if (!formatOf(picked.name)) return setProblem(`${picked.name} is not an STL or 3MF file.`);
    if (picked.size === 0) return setProblem(`${picked.name} is empty. Export it again.`);
    control.current?.abort();
    const c = new AbortController();
    control.current = c;
    setProblem(null);
    setFile({ name: picked.name, fraction: 0, upload: null });
    uploadFile(picked, (fraction) => !c.signal.aborted && setFile((f) => f && { ...f, fraction }), c.signal).then(
      (upload) => !c.signal.aborted && setFile({ name: upload.name || picked.name, fraction: 1, upload }),
      (error: Error) => {
        if (c.signal.aborted) return;
        setFile(null);
        setProblem(error.message);
      },
    );
  };
  const clear = () => {
    control.current?.abort();
    control.current = null;
    setFile(null);
    setProblem(null);
  };
  return { file, problem, choose, clear };
}

export type OwnUpload = ReturnType<typeof useOwnUpload>;

/**
 * Under the Test pick, for "own-model": a small drop area until there is a
 * file, its progress while it goes up, then the bed with the model on it and
 * one line under it (how to use it, or why it can't print there).
 */
export function OwnModelPick({
  own,
  bed,
  printerName,
  colour,
  placement,
  onPlace,
  paused,
}: {
  own: OwnUpload;
  /** Null until the printer's options are in. */
  bed: PrinterBed | null;
  printerName: string;
  /** What the model is drawn in. */
  colour: string;
  placement: OwnPlacement | null;
  onPlace: (placement: OwnPlacement | null) => void;
  /** The send box is open over it. */
  paused: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  // A file dropped anywhere on the page is taken (not opened by the browser), but not while the send box is up.
  const over = useWindowDrop((files) => !paused && files[0] && own.choose(files[0]));
  const browse = () => input.current?.click();
  const { file, problem } = own;
  const upload = file?.upload ?? null;
  const here = upload && placement?.upload === upload.id ? placement : null;
  const misfit = here ? fitWords(here.trouble, printerName) : null;

  return (
    <div className="flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        accept=".stl,.3mf"
        className="hidden"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const picked = e.target.files?.[0];
          // Lets the same file be picked again.
          e.target.value = "";
          if (picked) own.choose(picked);
        }}
      />

      {!file ? (
        <div
          className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-[12px_8px_14px_9px/9px_13px_8px_12px] border-2 border-dashed px-4 py-4 text-center transition-colors ${
            over ? "border-text bg-done-wash" : "border-[color-mix(in_srgb,var(--color-faint)_70%,var(--color-rule))] bg-link-wash/50"
          }`}
        >
          <span id="own-model-what" className="text-[0.9rem] text-quiet">
            {over ? "Let go to add it" : "Drop an STL or 3MF here, or"}
          </span>
          <Button size="s" icon="upload" onClick={browse} className={over ? "invisible" : ""} aria-describedby={problem ? "drop-error" : "own-model-what"}>
            Choose a file
          </Button>
        </div>
      ) : !upload ? (
        <div className="flex flex-col gap-1.5">
          <FileLine name={file.name} aside={<span className="tnum text-quiet">{Math.round(file.fraction * 100)}%</span>} onRemove={own.clear} removeLabel="Stop the upload" />
          <PercentBar percent={file.fraction * 100} />
        </div>
      ) : (
        <>
          <FileLine
            name={file.name}
            aside={here && <span className="tnum whitespace-nowrap text-quiet">{here.size.map((n) => Math.round(n)).join(" × ")} mm</span>}
            onChange={browse}
            onRemove={own.clear}
            removeLabel="Remove the model"
          />
          <div className="px relative overflow-hidden bg-well [--px-c:var(--color-rule)]" style={{ height: VIEW }}>
            {over && (
              <div aria-hidden className="pointer-events-none absolute inset-0 z-30 grid place-items-center bg-done-wash/90">
                <span className="font-hand text-[1.4rem] font-bold">Let go to use this one instead</span>
              </div>
            )}
            {bed ? (
              <Suspense fallback={<Skeleton className="size-full" />}>
                <OwnModelView key={upload.id} upload={upload} bed={bed} colour={colour} paused={paused} onPlace={onPlace} />
              </Suspense>
            ) : (
              <Skeleton className="size-full" />
            )}
          </div>
          <div aria-live="polite" className="min-h-[1.3rem]">
            {misfit ? (
              <p className="m-0 flex items-center gap-1.5 text-[0.84rem] font-medium text-back-deep">
                <PixelIcon name="warning" size={12} />
                {misfit}
              </p>
            ) : here ? (
              <p className="m-0 text-[0.84rem] text-quiet">Drag the model to move it. Drag the bed to look around; scroll to zoom.</p>
            ) : null}
          </div>
        </>
      )}

      {problem && <DropError error={problem} />}
    </div>
  );
}

/** The file's name in one line, with a way to change it and to take it away. */
function FileLine({ name, aside, onChange, onRemove, removeLabel }: { name: string; aside?: React.ReactNode; onChange?: () => void; onRemove: () => void; removeLabel: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-[0.86rem]">
      <PixelIcon name="cube" size={16} className="flex-none text-quiet" />
      <span className="min-w-0 truncate font-semibold" title={name}>
        {name}
      </span>
      {aside}
      <span className="ml-auto flex flex-none items-center gap-0.5">
        {onChange && (
          <Button size="s" kind="ghost" onClick={onChange}>
            Change
          </Button>
        )}
        <IconButton size="s" icon="x" label={removeLabel} onClick={onRemove} />
      </span>
    </div>
  );
}
