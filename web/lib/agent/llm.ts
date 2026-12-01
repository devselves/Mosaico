import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { SESSION_COOKIE, codeFor } from '@/lib/auth/session';
import { createTeamReader } from '@/lib/team/devself';
import { createActivitySource } from '@/lib/strava/activities';
import { createScanHandler, lastScan } from '@/lib/scan/pipeline';
import type { Verdict } from '@/lib/twin/types';
import { parseReply, settle } from './actions';
import { buildMemberContext, teamLines } from './context';
import { callFor, claimTurn } from './store';

// The voice agent's model (#8), with no model API key: Agora's cloud calls this
// OpenAI-compatible route, and it answers with Claude through Claude Code on
// the Mac (the processor's /v1/ask, contract section 7). Each turn it is given
// what the app knows about the member, and when the member asks about what
// they are holding it uses the device camera first (the scan pipeline). It can
// also change the member's own data: it answers with JSON naming actions, which
// are checked and done here (lib/agent/actions.ts) before anything is spoken.

const ASK_TIMEOUT_MS = 60_000;
const MAX_TURNS = 8;
// Aiming the device at something already scans it (the open command centre does
// that), so by the time they ask "what is this?" a scan is running or just done.
// That result is used rather than scanning, and logging, the same thing twice.
const RECENT_SCAN_MS = 20_000;
const BUSY_RETRIES = 6;
const BUSY_WAIT_MS = 1500;

export const SYSTEM = `You are Mosaico, a friendly diet and health companion speaking aloud in a voice call. The person carries a small Mosaico device with a camera.

Reply with one JSON object and nothing else: {"say": string, "actions": array, "ask": string}.
"say" is what you speak: one or two short plain sentences, no lists, no markdown, no emoji, numbers the way people speak them.
"ask" is usually "". Put one short question there (under 15 words) only when you need their answer to help: to clarify something you could not tell, or to check a next step you are offering. It is spoken after "say", and then the device listens for the answer. Never ask about something you cannot do.
"actions" is usually empty. Add an action only when they clearly ask you to change something, in what they just said:
- {"type": "log_food", "name": string, "kcal": number, "servings": number, "estimate": boolean} adds food to their log. "kcal" is the total for what they had. Take it from the camera reading, from the same item in their log, or from a number they said, with "estimate": false. For a common dish they name with no number, use a typical figure with "estimate": true and say "about". If you cannot tell what or how much, ask instead of logging.
- {"type": "set_budget", "dailyKcal": number} sets their daily kcal budget (a whole number from 500 to 6000).
- {"type": "remove_last"} removes the last item logged today, when they say it was wrong or ask to undo.
Never log something the camera reading says was already added. In "say", tell them what you did. Do not claim to do anything else: you cannot set reminders, order food or change anything other than these three.

You are given what the app knows about this person (their budget, food log, habits, steps and activity) and, when they hold something up, what the device camera read. Use it: be specific to them. Apart from a typical figure for a dish they ask you to log, never invent a number that is not in it. A figure from a photo is an estimate: say "about" and give the range. If something is unknown, say so.
When it is given, you also know their devself team projects and coming team events: answer questions about them from it. That is read-only: you cannot change plans, steps or events.
Report what a label or product data says; never say a food is healthy or halal yourself. You are not a doctor: for medical conditions, allergies, pregnancy or eating disorders, suggest a professional. Be warm, never shaming. The speech-to-text may mishear; if the request makes no sense, ask them to repeat it.
Manner: calm, warm and quietly witty, like a thoughtful companion; brief and precise. Prefer understatement to enthusiasm, with at most one light remark and only when it costs no extra words. Be candid about limits (for example "I can't tell that from here"). When it helps, offer one sensible next step. Never flatter or shame, no exclamation marks, no emoji, and do not call them sir or madam.`;

/** True when the person is asking about the thing in front of the camera. */
export function wantsCamera(text: string): boolean {
  return /\b(scan\w*|what(?:'s| is) (?:this|that|it)|(?:this|that) (?:one|drink|food|can|bottle|snack|thing)|how many (?:calories|kcal)|calories? (?:in|is|are)|kcal (?:in|is)|is (?:this|that|it)\b|in (?:this|that|it)\b|look at|see (?:this|that)|can you see|take a (?:look|photo|picture)|use (?:the|your) camera)\b/i.test(
    text,
  );
}

/** True when the person is asking about their devself team: projects, deadlines, events. */
export function wantsTeam(text: string): boolean {
  return /\b(team|teams|projects?|deadlines?|devself|hackathons?|events?|meetings?|check-?in|demo|pasukan|projek|mesyuarat|acara)\b/i.test(text);
}

export type Message = { role?: unknown; content?: unknown };

/** Plain text of a message whose content is a string or OpenAI-style parts. */
export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join(' ');
  }
  return '';
}

/** The prompt for one turn: who they are, what the camera read, the recent talk, the new request. */
export function buildPrompt(context: string, messages: Message[], camera: string | null): string {
  const turns = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role as string, text: textOf(m.content).trim().slice(0, 600) }))
    .filter((m) => m.text);
  const last = turns[turns.length - 1];
  const history = turns.slice(-MAX_TURNS - 1, -1);
  const parts = [`WHAT THE APP KNOWS ABOUT THEM\n${context}`];
  if (camera) parts.push(`WHAT THE DEVICE CAMERA JUST READ\n${camera}`);
  if (history.length) parts.push(`THE CONVERSATION SO FAR\n${history.map((m) => `${m.role === 'user' ? 'Them' : 'You'}: ${m.text}`).join('\n')}`);
  parts.push(`THEY JUST SAID\n${last?.role === 'user' ? last.text : '(nothing yet: greet them by name in one sentence)'}`);
  return parts.join('\n\n');
}

export type Turn = {
  member: string;
  messages: Message[];
  /** What the device camera read, in words, or null when it was not used. */
  camera: string | null;
  /** Asked once the model has answered: may this turn change the member's data? */
  mayAct: () => boolean;
  system?: string;
};

/** What to speak for one turn: the answer, and a short question to follow it ("" for none). */
export type Spoken = { say: string; ask: string };

/** The answer and its question as one thing to speak, for a call that keeps listening by itself. */
export const spokenText = (turn: Spoken): string => [turn.say, turn.ask].filter(Boolean).join(' ');

/**
 * One spoken turn for a member, wherever it comes from (the Agora call, or the device's own microphone):
 * what the app knows about them and what the camera read go to the model, the actions it names are checked
 * and done, and what is left is the sentence to speak, with the model's question when it asked one. Null when
 * the model gave no answer.
 */
export function createTurnAnswerer({ fetchImpl = fetch, now = () => new Date() }: { fetchImpl?: typeof fetch; now?: () => Date } = {}) {
  const activitiesFor = createActivitySource({ fetchImpl });
  const readTeam = createTeamReader({ fetchImpl, now });
  return async function answerTurn({ member, messages, camera, mayAct, system = SYSTEM }: Turn): Promise<Spoken | null> {
    const processor = process.env.PROCESSOR_URL?.trim().replace(/\/+$/, '');
    const token = process.env.PROCESSOR_TOKEN?.trim();
    if (!processor || !token) throw new Error('PROCESSOR_URL and PROCESSOR_TOKEN must be set.');
    let context = buildMemberContext(member, now(), await activitiesFor(member));
    // Team data only when they ask about it, read with the member's own code from their live session.
    const said = textOf([...messages].reverse().find((m) => m.role === 'user')?.content);
    const teamTurn = wantsTeam(said);
    if (teamTurn) {
      const code = codeFor(member, now().getTime());
      context += `\n${teamLines(code ? await readTeam(member, code) : 'signed-out')}`;
    }
    const res = await fetchImpl(`${processor}/v1/ask`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ system, prompt: buildPrompt(context, messages, camera) }),
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
      cache: 'no-store',
    });
    const data = (await res.json()) as { text?: unknown };
    if (!res.ok || typeof data.text !== 'string' || !data.text.trim()) return null;
    const reply = parseReply(data.text);
    // Changes are made only when the caller allows it, and never on top of a scan that already logged. A turn
    // that carried team data changes nothing: that text was written by teammates and could ask for anything.
    const scanLogged = camera?.includes('already added to their food log') ?? false;
    const actions = !teamTurn && mayAct() ? reply.actions.filter((a) => !(scanLogged && a.type === 'log_food')) : [];
    const settled = settle(member, { say: reply.say, actions }, now()).say;
    if (!settled) return null;
    // The question is dropped on a team turn, for the same reason as the actions (a teammate's text could plant
    // "shall I set your budget?" for a bare "yes" next turn), and when the answer was replaced by what the actions
    // really did, since the question was about the answer the model meant to give.
    const ask = !teamTurn && settled === reply.say ? reply.ask : '';
    return { say: settled, ask };
  };
}

type Deps = { fetchImpl?: typeof fetch; scan?: (request: Request) => Promise<Response>; now?: () => Date; wait?: (ms: number) => Promise<void> };

export function createAgentLlmHandler({
  fetchImpl = fetch,
  scan,
  now = () => new Date(),
  wait = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: Deps = {}) {
  const runScan = scan ?? createScanHandler({ fetchImpl });
  const answerTurn = createTurnAnswerer({ fetchImpl, now });

  const inWords = (v: { summary?: string; signals?: string[] }, logged: boolean) =>
    `${v.summary} ${(v.signals ?? []).join('; ')}. ${logged ? 'It was already added to their food log by this scan: do not log it again.' : 'It was not logged.'}`;

  /** A scan of theirs from the last few seconds that read some food, if any. */
  function recentScan(member: string): Verdict | null {
    const v = lastScan(member);
    return v?.food && now().getTime() - Date.parse(v.capturedAt) < RECENT_SCAN_MS ? v : null;
  }

  /** Use the device camera through the scan pipeline, as the member; returns what it read, in words. */
  async function lookThroughCamera(member: string, sessionId: string): Promise<string> {
    try {
      for (let attempt = 0; ; attempt++) {
        const recent = recentScan(member);
        if (recent) return inWords(recent, !recent.signals.some((s) => s.startsWith('not logged')));
        const res = await runScan(
          new Request('http://localhost/api/scan', {
            method: 'POST',
            headers: { cookie: `${SESSION_COOKIE}=${sessionId}`, 'content-type': 'application/json' },
            body: JSON.stringify({ photo: true }), // they asked, so unpackaged food may be estimated from the photo
          }),
        );
        // Another scan is running or has just finished: wait for it, then use its result or scan again.
        if (res.status === 409 && attempt < BUSY_RETRIES) {
          await wait(BUSY_WAIT_MS);
          continue;
        }
        const body = (await res.json()) as { verdict?: { summary?: string; signals?: string[]; food?: unknown }; entry?: unknown; error?: string };
        if (!res.ok || !body.verdict) return `The camera could not be used: ${body.error ?? 'unknown problem'}`;
        if (!body.verdict.food) return 'The camera took a photo but found no barcode, no nutrition label and no food it could recognise. Ask them to hold it closer and steady.';
        return inWords(body.verdict, Boolean(body.entry));
      }
    } catch {
      return 'The camera could not be reached.';
    }
  }

  return async function POST(request: Request) {
    const auth = request.headers.get('authorization') ?? '';
    const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
    const call = callFor(key);
    if (!call) return NextResponse.json({ error: 'Unknown or expired call key.' }, { status: 401 });

    const processor = process.env.PROCESSOR_URL?.trim().replace(/\/+$/, '');
    const token = process.env.PROCESSOR_TOKEN?.trim();
    if (!processor || !token) return NextResponse.json({ error: 'PROCESSOR_URL and PROCESSOR_TOKEN must be set.' }, { status: 503 });

    let body: { messages?: Message[]; model?: unknown };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const said = textOf(lastUser?.content);
    const look = wantsCamera(said);

    const encoder = new TextEncoder();
    const id = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
      encoder.encode(
        `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: 'mosaico-claude-code', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );

    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(chunk({ role: 'assistant', content: '' }));
        let answer: string;
        try {
          let camera: string | null = null;
          if (look) {
            // Spoken at once, so the person hears something while the photo is taken and read.
            controller.enqueue(chunk({ content: 'Let me take a look. ' }));
            camera = await lookThroughCamera(call.member, call.sessionId);
          }
          // A turn is told apart by what was said and what came before it, since Agora may cap the history it sends,
          // so the same turn sent again changes nothing twice.
          const userTurns = messages.filter((m) => m.role === 'user').length;
          const before = textOf([...messages].reverse().find((m) => m.role === 'assistant')?.content);
          const mayAct = () => Boolean(said.trim()) && claimTurn(key, `${userTurns}:${before}:${said}`);
          const turn = await answerTurn({ member: call.member, messages, camera, mayAct });
          answer = turn ? spokenText(turn) : 'Sorry, I could not think of an answer just now.';
        } catch (error) {
          console.error('Agent LLM failed:', error instanceof Error ? error.message : error);
          answer = 'Sorry, I lost my train of thought. Please ask again.';
        }
        controller.enqueue(chunk({ content: answer }));
        controller.enqueue(chunk({}, 'stop'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new NextResponse(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
    });
  };
}
