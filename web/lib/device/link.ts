import { NextResponse } from 'next/server';
import { isCrossSite, requireSession } from '@/lib/auth/session';
import { dataDb } from '@/lib/data/db';
import { deviceBase } from '@/lib/device/client';

// Whose device it is. There is one Mosaico, and a signed-in member links it to
// their account from the Twin panel; from then on its steps and scans count for
// that member only. The link is kept here, on the Mac. The device is only told
// a first name to show on its screen (POST /link, contracts section 4): its own
// web UI has no login, so it must never be the source of truth, and no
// credential is ever sent to it.

const PUSH_TIMEOUT_MS = 2000;

/** The member the device is linked to, or null. */
export function linkedMember(): string | null {
  const row = dataDb().prepare('SELECT member FROM device_link WHERE id = 1').get() as { member: string } | undefined;
  return row?.member ?? null;
}

export function setLink(member: string | null, now = new Date()) {
  if (member === null) dataDb().prepare('DELETE FROM device_link WHERE id = 1').run();
  else {
    dataDb()
      .prepare('INSERT INTO device_link (id, member, linked_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET member = excluded.member, linked_at = excluded.linked_at')
      .run(member, now.toISOString());
  }
}

/** True when this member may use the device as theirs: it is linked to them, or to nobody yet. */
export const mayUseDevice = (member: string) => {
  const linked = linkedMember();
  return linked === null || linked === member;
};

export function createLinkHandlers(fetchImpl: typeof fetch = fetch) {
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

  /** Best effort: the link holds even if the device is off and misses its new name. */
  async function showOnDevice(name: string | null) {
    const base = deviceBase();
    if (!base) return;
    await fetchImpl(`${base}/api/lua/twin/link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      cache: 'no-store',
    }).catch(() => undefined);
  }
  const status = (member: string) => {
    const linked = linkedMember();
    return { linkedTo: linked, mine: linked === member };
  };

  return {
    /** Who the device is linked to, and whether that is the caller. */
    async GET(request: Request) {
      const session = requireSession(request);
      if (session instanceof NextResponse) return session;
      return json(status(session.name));
    },
    /** Links the device to the caller. It takes the device over from whoever had it: there is one device. */
    async POST(request: Request) {
      if (isCrossSite(request)) return json({ error: 'Cross-site request refused.' }, 403);
      const session = requireSession(request);
      if (session instanceof NextResponse) return session;
      setLink(session.name);
      await showOnDevice(session.name.split(/\s+/)[0]);
      return json(status(session.name));
    },
    /** Unlinks the device, if it is the caller's. */
    async DELETE(request: Request) {
      if (isCrossSite(request)) return json({ error: 'Cross-site request refused.' }, 403);
      const session = requireSession(request);
      if (session instanceof NextResponse) return session;
      if (linkedMember() !== session.name) return json({ error: 'The device is not linked to you.' }, 409);
      setLink(null);
      await showOnDevice(null);
      return json(status(session.name));
    },
  };
}
