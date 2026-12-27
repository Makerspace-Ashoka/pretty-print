/**
 * What the slicer said about a slice, in words for the toast: why it failed,
 * and what it warned about when it worked.
 */

/** Bambu Studio's warning keys (from the 3MF's slice_info), in plain words. Others are spelled out from the key. */
const WARNING_WORDS: Record<string, string> = {
  bed_temperature_too_high_than_filament: "The bed is hotter than this filament likes: it may soften and come loose.",
  the_actual_nozzle_hrc_lower_than_the_required_nozzle_hrc: "This filament wears out the nozzle on the printer: it wants a hardened one.",
};

/** "some_warning_key" → "Some warning key." */
const spelled = (key: string) => {
  const words = key.replace(/[_-]+/g, " ").trim();
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}${/[.!?]$/.test(words) ? "" : "."}` : "";
};

/** The slice's warnings as stored ({ msg } from the 3MF, { text } from the slicer's log), each once, in words. */
export function sliceWarnings(stored: ReadonlyArray<Record<string, string>> | null | undefined): string[] {
  const out = new Set<string>();
  for (const w of stored ?? []) {
    const words = w.text?.trim() || (w.msg ? (WARNING_WORDS[w.msg] ?? spelled(w.msg)) : "");
    if (words) out.add(words);
  }
  return [...out];
}

/** "[2026-…] [0x1] [error] [File.cpp:12 fn] Object has no contact" → "Object has no contact". */
const bare = (line: string) => line.replace(/^(\s*\[[^\]]*\])+\s*/, "").trim();

/**
 * Why a slice failed, for a person: the reason saved with it, or when that is
 * only "Slicer exited with 1", the slicer's own error lines.
 */
export function sliceFailure(error: string | null, detail: string | null): string | null {
  if (error && !/^Slicer exited with/i.test(error)) return error;
  const lines = (detail ?? "").split("\n").filter((l) => l.trim());
  const errors = lines.filter((l) => /\[(error|fatal)\]/i.test(l)).map(bare).filter(Boolean);
  const said = errors.length ? errors.slice(-2).join(" ") : bare(lines.at(-1) ?? "");
  return said || error;
}
