import { randomBytes } from 'crypto';

// One secret per voice call. Agora's cloud calls our LLM route with it as the
// bearer key, which is how the route knows whose call it is: Agora has no
// session cookie. A key lasts as long as a call can (1 h) and names one member.

const TTL_MS = 60 * 60 * 1000;
type Call = { member: string; sessionId: string; expires: number; acted?: Set<string> };
const g = globalThis as typeof globalThis & { __mosaicoAgentCalls?: Map<string, Call> };
const calls = (g.__mosaicoAgentCalls ??= new Map<string, Call>());

export function createCallKey(member: string, sessionId: string, now = Date.now()): string {
  for (const [key, call] of calls) if (call.expires <= now) calls.delete(key);
  const key = randomBytes(32).toString('base64url');
  calls.set(key, { member, sessionId, expires: now + TTL_MS });
  return key;
}

export function callFor(key: string | null | undefined, now = Date.now()): { member: string; sessionId: string } | null {
  const call = key ? calls.get(key) : undefined;
  if (!call || call.expires <= now) return null;
  return { member: call.member, sessionId: call.sessionId };
}

/**
 * True the first time a call acts on a turn, false after. Agora resends the
 * whole conversation with every request and may retry one, and a retried
 * "log it" must not write twice.
 */
export function claimTurn(key: string | null | undefined, turn: string): boolean {
  const call = key ? calls.get(key) : undefined;
  if (!call) return false;
  const acted = (call.acted ??= new Set<string>());
  if (acted.has(turn)) return false;
  acted.add(turn);
  return true;
}
