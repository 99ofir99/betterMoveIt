/**
 * One board poll per stop, however many cards watch it.
 *
 * The results list shows the next buses under every card, and most cards board at the
 * same one or two stops: each card used to poll the stop's board on its own (27 identical
 * requests a minute for one results screen). Here watchers of a stop share one request
 * and one timer, and a slow answer is never overlapped by the next poll.
 */

import { api } from './api';
import type { DepartureGroup } from '../types';

const POLL_MS = 20_000;

type Listener = (departures: DepartureGroup[] | null) => void;

interface Entry {
  listeners: Set<Listener>;
  timer: number | null;
  inFlight: boolean;
  last: DepartureGroup[] | null;
  ctrl: AbortController;
}

const entries = new Map<string, Entry>();

function poll(stopId: string, entry: Entry): void {
  if (entry.inFlight) return;
  entry.inFlight = true;
  api
    .stopDepartures(stopId, entry.ctrl.signal)
    .then((board) => {
      entry.last = board.departures;
    })
    .catch(() => {
      entry.last = null;
    })
    .finally(() => {
      entry.inFlight = false;
      if (entry.ctrl.signal.aborted) return;
      for (const fn of entry.listeners) fn(entry.last);
    });
}

/** Watch a stop's board; `fn` gets each refresh (null when it failed). Returns unsubscribe. */
export function watchStopBoard(stopId: string, fn: Listener): () => void {
  let entry = entries.get(stopId);
  if (!entry) {
    entry = { listeners: new Set(), timer: null, inFlight: false, last: null, ctrl: new AbortController() };
    entries.set(stopId, entry);
    const e = entry;
    e.timer = window.setInterval(() => poll(stopId, e), POLL_MS);
    e.listeners.add(fn);
    poll(stopId, e);
  } else {
    entry.listeners.add(fn);
    if (entry.last) fn(entry.last);
  }
  const e = entry;
  return () => {
    e.listeners.delete(fn);
    if (e.listeners.size > 0) return;
    if (e.timer != null) window.clearInterval(e.timer);
    e.ctrl.abort();
    if (entries.get(stopId) === e) entries.delete(stopId);
  };
}
