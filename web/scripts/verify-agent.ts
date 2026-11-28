// Checks for the voice agent's model route (lib/agent). Run: node --import tsx scripts/verify-agent.ts
import { NextResponse } from 'next/server';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function main() {
  process.env.MOSAICO_MOCK = '1'; // in-memory database, mock activities
  process.env.PROCESSOR_URL = 'http://processor.test';
  process.env.PROCESSOR_TOKEN = 'processor-token';
  const { createAgentLlmHandler, wantsCamera, buildPrompt, textOf } = await import('../lib/agent/llm');
  const { createCallKey, callFor } = await import('../lib/agent/store');
  const { createSession } = await import('../lib/auth/session');
  const { addEntry } = await import('../lib/food/log');
  const { setBudget } = await import('../lib/diet/progress');

  for (const yes of ['what is this', 'How many calories is this?', 'can you scan it', "what's in this drink", 'use your camera'])
    assert(wantsCamera(yes), `camera wanted: ${yes}`);
  for (const no of ['what did I eat today', 'hello', 'how am I doing this week']) assert(!wantsCamera(no), `no camera: ${no}`);
  assert(textOf([{ type: 'text', text: 'hi' }, { type: 'image_url' }]) === 'hi ', 'parts are flattened to text');
  assert(buildPrompt('ctx', [], null).includes('greet them by name'), 'no user turn means a greeting');

  const sessionId = createSession('Aina Test', 'member-code');
  const key = createCallKey('Aina Test', sessionId);
  assert(callFor(key)?.member === 'Aina Test' && callFor('nope') === null, 'a call key names one member');
  assert(callFor(key, Date.now() + 61 * 60 * 1000) === null, 'a call key expires after an hour');

  setBudget('Aina Test', 2000);
  addEntry('Aina Test', { at: new Date().toISOString(), food: { name: 'Milk coffee', kcalPerServing: 89, source: 'manual' }, servings: 1, kcal: 89, source: 'manual' });
  addEntry('Someone Else', { at: new Date().toISOString(), food: { name: 'Secret cake', kcalPerServing: 500, source: 'manual' }, servings: 1, kcal: 500, source: 'manual' });

  const asked: { prompt: string; system: string }[] = [];
  const seen = { scans: 0 };
  const scanCount = (): number => seen.scans; // a call, so the checks below are not narrowed away
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    if (String(url) === 'http://processor.test/v1/ask') {
      assert(new Headers(init?.headers).get('authorization') === 'Bearer processor-token', 'the processor token is sent');
      asked.push(JSON.parse(String(init?.body)));
      return Response.json({ text: 'You have had 89 of 2000 kilocalories.' });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  const fakeScan = async (request: Request) => {
    seen.scans += 1;
    assert((request.headers.get('cookie') ?? '').includes(sessionId), 'the scan runs as the member');
    return NextResponse.json({ verdict: { summary: '100PLUS Original: 65 kcal per serving.', signals: ['65 kcal per serving'], food: { name: '100PLUS' } }, entry: {} });
  };
  const POST = createAgentLlmHandler({ fetchImpl: fakeFetch, scan: fakeScan });
  const post = (bearer: string | null, messages: unknown) =>
    POST(
      new Request('http://localhost/api/agent/llm/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify({ messages }),
      }),
    );

  assert((await post(null, [])).status === 401, 'no key: 401');
  assert((await post('wrong-key', [])).status === 401, 'a wrong key: 401');

  const res = await post(key, [{ role: 'system', content: 'ignored' }, { role: 'user', content: 'How am I doing today?' }]);
  const sse = await res.text();
  assert(res.status === 200 && res.headers.get('content-type') === 'text/event-stream', 'an SSE answer');
  assert(sse.includes('You have had 89 of 2000 kilocalories.') && sse.trim().endsWith('data: [DONE]'), 'the answer is streamed and closed');
  assert(scanCount() === 0, 'no camera for a question about the day');
  const prompt = asked[0].prompt;
  assert(prompt.includes('Aina Test') && prompt.includes('Daily budget 2000') && prompt.includes('Milk coffee (89 kcal)'), 'the prompt carries the member\'s own data');
  assert(!prompt.includes('Secret cake'), 'never another member\'s data');
  assert(!/\b\d{1,3}\.\d{3,}\b/.test(prompt), 'no coordinates in the prompt');
  assert(prompt.includes('THEY JUST SAID\nHow am I doing today?') && !prompt.includes('ignored'), 'Agora\'s system message is not passed on');

  const look = await (await post(key, [{ role: 'user', content: 'How many calories is this?' }])).text();
  assert(scanCount() === 1 && look.indexOf('Let me take a look.') < look.indexOf('You have had'), 'the camera is used, and a filler is spoken first');
  assert(asked[1].prompt.includes('WHAT THE DEVICE CAMERA JUST READ\n100PLUS Original: 65 kcal per serving.'), 'the camera reading reaches the model');

  console.log('Agent checks passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
