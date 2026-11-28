import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

// One secret per voice call. Agora's cloud calls our LLM route with it as the
// bearer key, which is how the route knows whose call it is: Agora has no
// session cookie. A key lasts as long as a call can (1 h) and names one member.
//
// The key is not looked up in memory: it is the member and their session,
// encrypted (AES-256-GCM) with a secret only this Mac has, derived from
// PROCESSOR_TOKEN. So it still works after the web app restarts mid-call, and
// when the call was started on another instance of the app (a dev server next
// to the one behind the tunnel), both of which answered 401 before. Agora
// cannot read the session id inside it.

const TTL_MS = 60 * 60 * 1000;
type Payload = { m: string; s: string; e: number };

function secret(): Buffer | null {
  const token = process.env.PROCESSOR_TOKEN?.trim();
  return token ? createHash('sha256').update(`mosaico-call-key:${token}`).digest() : null;
}

export function createCallKey(member: string, sessionId: string, now = Date.now()): string {
  const key = secret();
  if (!key) throw new Error('PROCESSOR_TOKEN must be set to start a call with our own model.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const payload: Payload = { m: member, s: sessionId, e: now + TTL_MS };
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function callFor(callKey: string | null | undefined, now = Date.now()): { member: string; sessionId: string } | null {
  const key = secret();
  if (!key || !callKey) return null;
  try {
    const raw = Buffer.from(callKey, 'base64url');
    if (raw.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const p = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')) as Payload;
    if (typeof p.m !== 'string' || typeof p.s !== 'string' || typeof p.e !== 'number' || p.e <= now) return null;
    return { member: p.m, sessionId: p.s };
  } catch {
    return null; // not ours, or tampered with
  }
}

const g = globalThis as typeof globalThis & { __mosaicoAgentTurns?: Map<string, Set<string>> };
const turns = (g.__mosaicoAgentTurns ??= new Map<string, Set<string>>());

/**
 * True the first time a call acts on a turn, false after. Agora resends the
 * whole conversation with every request and may retry one, and a retried
 * "log it" must not write twice. Kept in memory: a restart mid-call forgets
 * which turns were acted on.
 */
export function claimTurn(callKey: string | null | undefined, turn: string): boolean {
  if (!callKey || !callFor(callKey)) return false;
  if (turns.size > 200) turns.clear();
  const acted = turns.get(callKey) ?? new Set<string>();
  turns.set(callKey, acted);
  if (acted.has(turn)) return false;
  acted.add(turn);
  return true;
}
