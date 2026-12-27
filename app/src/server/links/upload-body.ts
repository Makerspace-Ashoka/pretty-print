/**
 * A request body that says how much of it has gone: the parts are handed to
 * fetch in small pieces, and each piece taken counts as sent. Fetch only asks
 * for more as the socket drains, so the count runs close behind the wire.
 */

const PIECE = 64 * 1024;

export function bodyWithProgress(parts: Uint8Array[], onProgress: (fraction: number) => void): { body: ReadableStream<Uint8Array>; length: number } {
  const length = parts.reduce((n, p) => n + p.length, 0);
  let part = 0;
  let at = 0;
  let sent = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        while (part < parts.length && at >= parts[part]!.length) {
          part += 1;
          at = 0;
        }
        if (part >= parts.length) return controller.close();
        const piece = parts[part]!.subarray(at, at + PIECE);
        at += piece.length;
        sent += piece.length;
        controller.enqueue(piece);
        onProgress(length ? sent / length : 1);
      },
    },
    { highWaterMark: 0 },
  );
  return { body, length };
}

/** Time enough for a slow printer: two minutes, or 10 KB a second if that is longer. */
export const uploadTimeoutMs = (bytes: number) => Math.max(120_000, Math.ceil(bytes / 10));

/** At most a few updates a second: whole percents, and never the same twice. */
export function throttledProgress(set: (fraction: number) => void) {
  let last = -1;
  return (fraction: number) => {
    const percent = Math.floor(fraction * 100);
    if (percent === last) return;
    last = percent;
    set(percent / 100);
  };
}
