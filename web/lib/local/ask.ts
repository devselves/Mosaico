import { NextResponse } from 'next/server';
import { SYSTEM, createTurnAnswerer, type Message } from '@/lib/agent/llm';
import { linkedMember } from '@/lib/device/link';
import { refuseLocal } from '@/lib/local/summary';

// POST /api/local/ask: one spoken turn from the device's own microphone (server/talk.py), answered as the
// member the device is linked to, with the same model, the same knowledge of them and the same three actions
// (log food, set budget, undo) as the voice call. Loopback and MOSAICO_LOCAL_TOKEN only. With no link there is
// nobody to answer as, so it says so (409) and the caller gives a general answer instead.
//
// It answers whoever the device is linked to: that says who linked it, not who is speaking to it.

const MAX_SAID = 600;
const MAX_CAMERA = 2000;
const MAX_HISTORY = 8;

// The call's instructions, plus what differs on the device: a small microphone and people who may speak Malay.
const DEVICE_SYSTEM = `${SYSTEM}\nThis turn comes from the device's own small microphone: the transcript is noisy and may be in Malay. Answer in the language the person used. On this device never use "ask" to offer a change to their data (logging, budget, undo): the answer is heard without a tap and cannot change anything.`;
// A follow-up is heard without a tap, right after the device asked something. Whisper turns the board's background
// noise into short words now and then (measured: "Tidak" from gated noise), so such a turn may not change anything.
const FOLLOW_UP_NOTE = `\nThis turn was heard without a tap, right after you asked a question, so it may be background noise rather than an answer. Change nothing this turn: give no actions, and if they want a change, ask them to tap and say it.`;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export function createLocalAskHandler(deps: { fetchImpl?: typeof fetch; now?: () => Date } = {}) {
  const answerTurn = createTurnAnswerer(deps);

  return async function POST(request: Request) {
    const refused = refuseLocal(request);
    if (refused) return refused;
    const member = linkedMember();
    if (!member) return json({ error: 'The device is not linked to a member.' }, 409);

    let body: { said?: unknown; camera?: unknown; history?: unknown; followUp?: unknown };
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid JSON body' }, 400);
    }
    const said = typeof body.said === 'string' ? body.said.trim().slice(0, MAX_SAID) : '';
    if (!said) return json({ error: 'Nothing was said.' }, 400);
    const camera = typeof body.camera === 'string' && body.camera.trim() ? body.camera.trim().slice(0, MAX_CAMERA) : null;
    const history: Message[] = (Array.isArray(body.history) ? body.history : [])
      .filter((h): h is { role: string; text: string } => {
        const m = h as { role?: unknown; text?: unknown } | null;
        return !!m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string';
      })
      .slice(-MAX_HISTORY)
      .map((h) => ({ role: h.role, content: h.text }));

    try {
      // Each request is one thing they just said, so it may act once, unless it was heard without a tap.
      const followUp = body.followUp === true;
      const turn = await answerTurn({
        member,
        messages: [...history, { role: 'user', content: said }],
        camera,
        mayAct: () => !followUp,
        system: followUp ? DEVICE_SYSTEM + FOLLOW_UP_NOTE : DEVICE_SYSTEM,
      });
      if (!turn) return json({ error: 'The model gave no answer.' }, 502);
      return json(turn.ask ? { say: turn.say, ask: turn.ask } : { say: turn.say });
    } catch (error) {
      console.error('Local ask failed:', error instanceof Error ? error.message : error);
      return json({ error: 'The answer could not be made.' }, 502);
    }
  };
}
