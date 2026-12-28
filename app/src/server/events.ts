import type { LivePrinters, Topic } from "@shared/api";

/**
 * A tiny in-process announcer. Anything that changes data says which topic
 * changed; every open page hears it over GET /api/events and refetches.
 */
const listeners = new Set<(topic: Topic) => void>();

export function announce(...topics: Topic[]) {
  for (const topic of topics) for (const listener of listeners) listener(topic);
}

export function onAnnounce(listener: (topic: Topic) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What the printers report, itself: sent to the open pages that may see it, so they need not fetch the list for each reading. */
const liveListeners = new Set<(live: LivePrinters) => void>();

export function announceLive(live: LivePrinters) {
  for (const listener of liveListeners) listener(live);
}

export function onLive(listener: (live: LivePrinters) => void) {
  liveListeners.add(listener);
  return () => {
    liveListeners.delete(listener);
  };
}

/** Someone may be looking: worth working out what to send. */
export const liveWanted = () => liveListeners.size > 0;
