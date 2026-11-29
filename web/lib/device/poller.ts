// The one reader of the device's state (docs/contracts.md section 4, `state`).
//
// The board serves about three requests a second and gets slower, not just
// busier, with more than two at once; measured, one `state` read in six did
// not answer at all. Every open tab used to read it three times over, and
// direct talk a fourth. Now this reads it once a second and everything else
// (the twin, the device proxy's `state`, the local routes) reads the copy
// here, so the load on the board is the same with one reader or twenty.
//
// It reads only while something has asked in the last few seconds, one request
// at a time, and asks the board only for events it has not seen. Events are
// kept so each reader can pass its own `since`.

const POLL_MS = 1000;
const TIMEOUT_MS = 4000;
const IDLE_MS = 15_000; // stop reading the board when nothing has asked for this long
const STALE_MS = 6000; // a copy older than this is "the device did not answer"
const MAX_EVENTS = 200;

type Raw = Record<string, unknown>;
type DeviceEvent = { seq: number } & Raw;

const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One read of the board: when it ended, how long it took, and whether it answered. */
export type PollRecord = { at: number; ms: number; ok: boolean };
const KEEP_POLLS = 120;

export type Poller = {
  /** The most recent reads of the board, oldest first, for the model panel (tools/model). */
  stats(): { pollMs: number; polls: PollRecord[] };
  /** The latest state with the events after `since`, or null when the device is not answering. */
  read(since?: number): Promise<Raw | null>;
  stop(): void;
};

export function createPoller(
  base: string,
  fetchImpl: typeof fetch = fetch,
  { now = () => Date.now(), pollMs = POLL_MS, minGapMs = pollMs }: { now?: () => number; pollMs?: number; minGapMs?: number } = {},
): Poller {
  let latest: { at: number; state: Raw } | null = null;
  let events: DeviceEvent[] = [];
  let lastSeq = 0;
  let uptime: number | null = null;
  let lastAsked = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;

  let polls: PollRecord[] = [];

  let lastStart = -Infinity;

  async function pollOnce() {
    const started = now();
    lastStart = started;
    const ok = await readBoard();
    polls.push({ at: now(), ms: now() - started, ok });
    if (polls.length > KEEP_POLLS) polls = polls.slice(-KEEP_POLLS);
  }

  async function readBoard(): Promise<boolean> {
    try {
      const res = await fetchImpl(`${base}/api/lua/twin/state${lastSeq ? `?since=${lastSeq}` : ''}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      });
      if (!res.ok) return false;
      const raw: unknown = await res.json();
      if (!isObj(raw)) return false;
      const up = typeof raw.uptime === 'number' ? raw.uptime : null;
      if (up !== null && uptime !== null && up < uptime) {
        // The device restarted: its event numbers start again, so what was kept no longer lines up.
        // This read asked for events after the old number; the next asks from the start.
        events = [];
        lastSeq = 0;
      } else {
        for (const e of Array.isArray(raw.events) ? raw.events : []) {
          if (isObj(e) && typeof e.seq === 'number' && e.seq > lastSeq) {
            events.push(e as DeviceEvent);
            lastSeq = e.seq;
          }
        }
        if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS);
      }
      uptime = up;
      const { events: _dropped, ...state } = raw;
      latest = { at: now(), state };
      return true;
    } catch {
      return false; // no answer this time; the copy goes stale by itself
    }
  }

  function poll(): Promise<void> {
    inFlight ??= pollOnce().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function schedule() {
    if (timer) return;
    timer = setTimeout(async () => {
      timer = null;
      if (now() - lastAsked > IDLE_MS) return; // nobody is looking: leave the board alone
      await poll();
      schedule();
    }, pollMs);
  }

  return {
    async read(since = 0) {
      lastAsked = now();
      // First reader, or back after a pause. Never more often than the timer would: a board that is off
      // fails at once, and without this every reader's request would become a request to the board.
      const stale = !latest || now() - latest.at > STALE_MS;
      if (stale && (inFlight || now() - lastStart >= minGapMs)) await poll();
      schedule();
      if (!latest || now() - latest.at > STALE_MS) return null;
      const after = events.filter((e) => e.seq > since);
      return after.length ? { ...latest.state, events: after } : { ...latest.state };
    },
    stats: () => ({ pollMs, polls: [...polls] }),
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

// One per server process and device address, kept across module reloads.
const shared = globalThis as { __mosaicoPoller?: { base: string; poller: Poller } };

/** The shared copy of the device's state for this address. */
export function readSharedState(base: string, since = 0): Promise<Raw | null> {
  if (shared.__mosaicoPoller?.base !== base) {
    shared.__mosaicoPoller?.poller.stop();
    shared.__mosaicoPoller = { base, poller: createPoller(base) };
  }
  return shared.__mosaicoPoller.poller.read(since);
}

/** The shared poller's recent reads, or none when nothing has read the device yet. */
export function sharedPollerStats(): { pollMs: number; polls: PollRecord[] } | null {
  return shared.__mosaicoPoller?.poller.stats() ?? null;
}
