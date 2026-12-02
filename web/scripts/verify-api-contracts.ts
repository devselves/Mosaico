import { AgoraClient, Agent } from 'agora-agents';
import { RtcTokenBuilder } from 'agora-token';
import { NextRequest } from 'next/server';
import { SESSION_COOKIE, createSession } from '../lib/auth/session';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function getJson(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

process.env.NEXT_PUBLIC_AGORA_APP_ID = '0123456789abcdef0123456789abcdef';
process.env.NEXT_AGORA_APP_CERTIFICATE = 'fedcba9876543210fedcba9876543210';

// The twin and voice-agent routes need a signed-in member (lib/auth/session.ts).
const SESSION = `${SESSION_COOKIE}=${createSession('Test member', 'test-code')}`;
function withSession(init: ConstructorParameters<typeof NextRequest>[1] = {}) {
  return { ...init, headers: { ...((init.headers as Record<string, string>) ?? {}), cookie: SESSION } };
}

async function verifyGenerateAgoraTokenRoute() {
  const { GET: generateAgoraToken } =
    await import('../app/api/generate-agora-token/route');
  const originalBuildTokenWithRtm = RtcTokenBuilder.buildTokenWithRtm;
  let tokenBuilderArgs: unknown[] | null = null;

  RtcTokenBuilder.buildTokenWithRtm = ((...args: unknown[]) => {
    tokenBuilderArgs = args;
    return 'mock-rtc-rtm-token';
  }) as typeof RtcTokenBuilder.buildTokenWithRtm;

  try {
    const request = new NextRequest('http://localhost:3000/api/generate-agora-token?uid=4321&channel=test-channel', withSession());
    const response = await generateAgoraToken(request);
    const body = await getJson(response);

    assert(
      response.status === 200,
      'GET /api/generate-agora-token should return 200',
    );
    assert(
      body.token === 'mock-rtc-rtm-token',
      'GET /api/generate-agora-token should return the built token',
    );
    assert(
      body.uid === '4321',
      'GET /api/generate-agora-token should preserve the requested uid',
    );
    assert(
      body.channel === 'test-channel',
      'GET /api/generate-agora-token should preserve the requested channel',
    );

    assert(
      Array.isArray(tokenBuilderArgs),
      'GET /api/generate-agora-token should call buildTokenWithRtm',
    );
    assert(
      tokenBuilderArgs?.[2] === 'test-channel',
      'buildTokenWithRtm should use the requested channel',
    );
    assert(
      tokenBuilderArgs?.[3] === '4321',
      'buildTokenWithRtm should receive the requested uid as account string',
    );
  } finally {
    RtcTokenBuilder.buildTokenWithRtm = originalBuildTokenWithRtm;
  }
}

async function verifyGenerateAgoraTokenReplacesZeroUid() {
  const { GET: generateAgoraToken } =
    await import('../app/api/generate-agora-token/route');
  const originalBuildTokenWithRtm = RtcTokenBuilder.buildTokenWithRtm;
  let tokenBuilderArgs: unknown[] | null = null;

  RtcTokenBuilder.buildTokenWithRtm = ((...args: unknown[]) => {
    tokenBuilderArgs = args;
    return 'mock-rtc-rtm-token';
  }) as typeof RtcTokenBuilder.buildTokenWithRtm;

  try {
    const request = new NextRequest('http://localhost:3000/api/generate-agora-token?uid=0&channel=test-channel', withSession());
    const response = await generateAgoraToken(request);
    const body = await getJson(response);

    assert(
      response.status === 200,
      'GET /api/generate-agora-token?uid=0 should return 200',
    );
    assert(
      typeof body.uid === 'string' && body.uid !== '0',
      'GET /api/generate-agora-token?uid=0 should generate an RTM-safe uid',
    );
    assert(
      Array.isArray(tokenBuilderArgs) && tokenBuilderArgs[3] === body.uid,
      'buildTokenWithRtm should mint the token for the generated uid',
    );
  } finally {
    RtcTokenBuilder.buildTokenWithRtm = originalBuildTokenWithRtm;
  }
}

async function verifyChatCompletionsMissingEnv() {
  const { createChatCompletionsHandler } =
    await import('../lib/chat-completions');
  const originalApiKey = process.env.NEXT_LLM_API_KEY;
  const originalUrl = process.env.NEXT_LLM_URL;

  delete process.env.NEXT_LLM_API_KEY;
  delete process.env.NEXT_LLM_URL;

  const handler = createChatCompletionsHandler({
    createOpenAIClient: (() => {
      throw new Error('createOpenAI should not be called when env is missing');
    }) as never,
    streamTextImpl: (() => {
      throw new Error('streamText should not be called when env is missing');
    }) as never,
  });

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/chat/completions',
      {
        body: JSON.stringify({ messages: [] }),
        method: 'POST',
      },
    );
    const response = await handler(request);
    const body = await getJson(response);

    assert(
      response.status === 500,
      'POST /api/chat/completions should reject missing LLM env',
    );
    assert(
      body.error === 'NEXT_LLM_API_KEY and NEXT_LLM_URL must be set',
      'POST /api/chat/completions should explain missing LLM env',
    );
  } finally {
    if (originalApiKey === undefined) {
      delete process.env.NEXT_LLM_API_KEY;
    } else {
      process.env.NEXT_LLM_API_KEY = originalApiKey;
    }
    if (originalUrl === undefined) {
      delete process.env.NEXT_LLM_URL;
    } else {
      process.env.NEXT_LLM_URL = originalUrl;
    }
  }
}

async function verifyChatCompletionsInvalidJson() {
  const { createChatCompletionsHandler } =
    await import('../lib/chat-completions');
  const originalApiKey = process.env.NEXT_LLM_API_KEY;
  const originalUrl = process.env.NEXT_LLM_URL;
  process.env.NEXT_LLM_API_KEY = 'test-key';
  process.env.NEXT_LLM_URL = 'https://example.test/v1/chat/completions';

  const handler = createChatCompletionsHandler({
    createOpenAIClient: (() => {
      throw new Error('createOpenAI should not be called for invalid JSON');
    }) as never,
    streamTextImpl: (() => {
      throw new Error('streamText should not be called for invalid JSON');
    }) as never,
  });

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/chat/completions',
      {
        body: '{not json',
        method: 'POST',
      },
    );
    const response = await handler(request);
    const body = await getJson(response);

    assert(
      response.status === 400,
      'POST /api/chat/completions should reject invalid JSON',
    );
    assert(
      body.error === 'Invalid JSON body',
      'POST /api/chat/completions should explain invalid JSON',
    );
  } finally {
    if (originalApiKey === undefined) {
      delete process.env.NEXT_LLM_API_KEY;
    } else {
      process.env.NEXT_LLM_API_KEY = originalApiKey;
    }
    if (originalUrl === undefined) {
      delete process.env.NEXT_LLM_URL;
    } else {
      process.env.NEXT_LLM_URL = originalUrl;
    }
  }
}

async function verifyChatCompletionsSseDone() {
  const { createChatCompletionsHandler } =
    await import('../lib/chat-completions');
  const originalApiKey = process.env.NEXT_LLM_API_KEY;
  const originalUrl = process.env.NEXT_LLM_URL;
  process.env.NEXT_LLM_API_KEY = 'test-key';
  process.env.NEXT_LLM_URL = 'https://example.test/v1/chat/completions';

  let capturedBaseUrl: string | undefined;
  let capturedModelId: string | undefined;
  let capturedMessages: unknown;

  const handler = createChatCompletionsHandler({
    createOpenAIClient: ((options: { baseURL?: string }) => {
      capturedBaseUrl = options.baseURL;
      return (modelId: string) => {
        capturedModelId = modelId;
        return { modelId };
      };
    }) as never,
    streamTextImpl: ((options: { messages?: unknown }) => {
      capturedMessages = options.messages;
      return {
        textStream: (async function* () {
          yield 'hello';
          yield ' world';
        })(),
      };
    }) as never,
  });

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/chat/completions',
      {
        body: JSON.stringify({
          model: 'caller-model-ignored-for-routing',
          messages: [{ role: 'user', content: 'Hi' }],
        }),
        method: 'POST',
      },
    );
    const response = await handler(request);
    const text = await response.text();

    assert(
      response.status === 200,
      'POST /api/chat/completions should return 200 for a valid request',
    );
    assert(
      response.headers.get('content-type') === 'text/event-stream',
      'POST /api/chat/completions should return SSE content type',
    );
    assert(
      capturedBaseUrl === 'https://example.test/v1',
      'POST /api/chat/completions should pass base URL without /chat/completions',
    );
    assert(
      capturedModelId === 'gpt-4o',
      'POST /api/chat/completions should route to the pinned server model',
    );
    assert(
      JSON.stringify(capturedMessages) ===
        JSON.stringify([{ role: 'user', content: 'Hi' }]),
      'POST /api/chat/completions should pass request messages to streamText',
    );
    assert(
      text.includes('data: [DONE]'),
      'POST /api/chat/completions should terminate with [DONE]',
    );
    assert(
      text.includes('"content":"hello"') && text.includes('"content":" world"'),
      'POST /api/chat/completions should stream text chunks as OpenAI-compatible deltas',
    );
  } finally {
    if (originalApiKey === undefined) {
      delete process.env.NEXT_LLM_API_KEY;
    } else {
      process.env.NEXT_LLM_API_KEY = originalApiKey;
    }
    if (originalUrl === undefined) {
      delete process.env.NEXT_LLM_URL;
    } else {
      process.env.NEXT_LLM_URL = originalUrl;
    }
  }
}

async function verifyInviteAgentValidation() {
  const { POST: inviteAgent } = await import('../app/api/invite-agent/route');
  const request = new NextRequest('http://localhost:3000/api/invite-agent', withSession({
    body: JSON.stringify({ channel_name: 'missing-requester' }),
    method: 'POST',
  }));
  const response = await inviteAgent(request);
  const body = await getJson(response);

  assert(
    response.status === 400,
    'POST /api/invite-agent should reject missing fields',
  );
  assert(
    body.error === 'channel_name and requester_id are required',
    'POST /api/invite-agent should explain validation failure',
  );
}

async function verifyInviteAgentSuccess() {
  const { POST: inviteAgent } = await import('../app/api/invite-agent/route');
  const originalCreateSession = Agent.prototype.createSession;
  let capturedSessionConfig: {
    channel?: string;
    agentUid?: string;
    remoteUids?: string[];
  } | null = null;
  let capturedAgent: Agent | null = null;

  Agent.prototype.createSession = (function (this: Agent, sessionConfig: unknown) {
    capturedAgent = this;
    capturedSessionConfig = sessionConfig as {
      channel?: string;
      agentUid?: string;
      remoteUids?: string[];
    };
    return {
      start: async () => 'mock-agent-id',
    };
  }) as unknown as typeof Agent.prototype.createSession;

  try {
    const request = new NextRequest('http://localhost:3000/api/invite-agent', withSession({
      body: JSON.stringify({
        requester_id: 'user-4321',
        channel_name: 'test-channel',
      }),
      method: 'POST',
    }));
    const response = await inviteAgent(request);
    const body = await getJson(response);

    assert(
      response.status === 200,
      'POST /api/invite-agent should return 200 on success',
    );
    assert(
      body.agent_id === 'mock-agent-id',
      'POST /api/invite-agent should return the started agent id',
    );
    assert(
      body.state === 'RUNNING',
      'POST /api/invite-agent should return RUNNING state',
    );
    assert(
      capturedSessionConfig !== null,
      'POST /api/invite-agent should call createSession',
    );
    const sessionConfig = capturedSessionConfig as {
      channel?: string;
      agentUid?: string;
      remoteUids?: string[];
    };

    assert(
      sessionConfig.channel === 'test-channel',
      'POST /api/invite-agent should pass the requested channel to createSession',
    );
    assert(
      sessionConfig.agentUid === '123456',
      'POST /api/invite-agent should use the shared default agent UID',
    );
    assert(
      JSON.stringify(sessionConfig.remoteUids) ===
        JSON.stringify(['user-4321']),
      'POST /api/invite-agent should scope the session to the requesting user',
    );
    const agent = capturedAgent as Agent | null;
    assert(
      agent?.instructions?.includes('Mosaico') && !agent.instructions.includes('Ada'),
      'POST /api/invite-agent should start the agent with the Mosaico prompt',
    );
    assert(
      agent?.greeting?.includes('Mosaico'),
      'POST /api/invite-agent should start the agent with the Mosaico greeting',
    );
  } finally {
    Agent.prototype.createSession = originalCreateSession;
  }
}

async function verifyStopConversationValidation() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');
  const request = new NextRequest('http://localhost:3000/api/stop-conversation', withSession({
      body: JSON.stringify({}),
      method: 'POST',
    }),
  );
  const response = await stopConversation(request);
  const body = await getJson(response);

  assert(
    response.status === 400,
    'POST /api/stop-conversation should reject missing agent_id',
  );
  assert(
    body.error === 'agent_id is required',
    'POST /api/stop-conversation should explain validation failure',
  );
}

async function verifyStopConversationSuccess() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');
  const originalStopAgent = AgoraClient.prototype.stopAgent;
  let stoppedAgentId: string | null = null;

  AgoraClient.prototype.stopAgent = async function (
    this: AgoraClient,
    agentId: string,
  ) {
    stoppedAgentId = agentId;
  } as typeof AgoraClient.prototype.stopAgent;

  try {
    const request = new NextRequest('http://localhost:3000/api/stop-conversation', withSession({
        body: JSON.stringify({ agent_id: 'mock-agent-id' }),
        method: 'POST',
      }),
    );
    const response = await stopConversation(request);
    const body = await getJson(response);

    assert(
      response.status === 200,
      'POST /api/stop-conversation should return 200 on success',
    );
    assert(
      body.success === true,
      'POST /api/stop-conversation should return success',
    );
    assert(
      stoppedAgentId === 'mock-agent-id',
      'POST /api/stop-conversation should call stopAgent with the requested agent id',
    );
  } finally {
    AgoraClient.prototype.stopAgent = originalStopAgent;
  }
}

async function verifyHealthRoute() {
  const { GET: health } = await import('../app/api/health/route');

  const ok = health();
  const okBody = await getJson(ok);
  assert(ok.status === 200, 'GET /api/health should return 200 when configured');
  assert(okBody.status === 'ok', 'GET /api/health should report ok');
  assert(
    !JSON.stringify(okBody).includes(process.env.NEXT_AGORA_APP_CERTIFICATE!),
    'GET /api/health must never return the App Certificate',
  );

  const original = process.env.NEXT_AGORA_APP_CERTIFICATE;
  delete process.env.NEXT_AGORA_APP_CERTIFICATE;
  try {
    const bad = health();
    const badBody = await getJson(bad);
    assert(bad.status === 503, 'GET /api/health should return 503 when misconfigured');
    assert(
      (badBody.checks as Record<string, boolean>).agoraAppCertificate === false,
      'GET /api/health should flag the missing App Certificate',
    );
  } finally {
    process.env.NEXT_AGORA_APP_CERTIFICATE = original;
  }
}

async function verifyTwinRouteAndEnvironmentRows() {
  const { GET: twin } = await import('../app/api/twin/route');
  const { mockTwinState } = await import('../lib/twin/mock');
  const { environmentRows, foodRows } = await import('../lib/twin/format');

  const response = await twin(new NextRequest('http://localhost:3000/api/twin', withSession()));
  const body = await getJson(response);
  assert(response.status === 200, 'GET /api/twin should return 200');
  assert(
    response.headers.get('cache-control') === 'no-store',
    'GET /api/twin should not be cached',
  );
  assert(body.version === 1, 'GET /api/twin should return twin version 1');

  const full = mockTwinState().environment;
  const fullRows = environmentRows(full);
  assert(
    fullRows.length === Object.keys(full).length,
    'environmentRows should show every mock environment field',
  );
  for (const key of Object.keys(full) as (keyof typeof full)[]) {
    const partial = { ...full };
    delete partial[key];
    const rows = environmentRows(partial);
    assert(
      rows.length === fullRows.length - 1,
      `environmentRows should skip only the missing ${key} field`,
    );
  }
  assert(environmentRows({}).length === 0, 'environmentRows({}) should be empty');
  assert(environmentRows(undefined).length === 0, 'environmentRows(undefined) should be empty');
  assert(
    environmentRows({ light: {} as never, accel: { x: 1 } as never }).length === 0,
    'environmentRows should skip partial device objects instead of throwing',
  );

  const food = mockTwinState().verdict?.food;
  assert(food, 'the mock twin should carry a food result');
  assert(
    JSON.stringify(foodRows(food).map((r) => r.label)) ===
      JSON.stringify(['Per serving', 'Per 100 g', 'Barcode', 'Source']),
    'foodRows should show kcal per serving, per 100 g, barcode and source',
  );
  assert(
    foodRows(food)[0].value === '120 kcal (28 g)',
    'foodRows should put the serving size next to kcal per serving',
  );
  assert(
    foodRows({ name: 'Plain', source: 'label' }).map((r) => r.label).join() === 'Source',
    'foodRows should skip missing kcal, serving and barcode',
  );
  assert(foodRows(undefined).length === 0, 'foodRows(undefined) should be empty');
  assert(
    !foodRows(food).some((r) => /healthy|halal/i.test(r.value)),
    'foodRows must never judge a product as healthy or halal',
  );
}

async function verifyRadarPlacement() {
  const { radarFraction, radarPoint, radarRingFractions } = await import('../lib/twin/radar');
  const { mockTwinState } = await import('../lib/twin/mock');
  const { rings, nodes } = mockTwinState().radar;
  const ringAt = radarRingFractions(rings);
  const band = (rssi: number) => ringAt.findIndex((f) => radarFraction(rssi) <= f);

  // reapan's formula, shared with the device and panvim (contracts section 1).
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  assert(
    close(ringAt[0], 20 / 70) && close(ringAt[1], 40 / 70) && close(ringAt[2], 60 / 70),
    'rings -50/-70/-90 should sit at 0.29, 0.57 and 0.86 of the radius',
  );
  // Inside -50 is band 0, -50..-70 band 1, -70..-90 band 2.
  const expected: Record<string, number> = { n1: 0, n2: 1, n3: 2, n4: 2 };
  for (const node of nodes) {
    assert(
      band(node.rssi) === expected[node.id],
      `radar node ${node.id} (${node.rssi} dBm) should sit in band ${expected[node.id]}`,
    );
  }
  assert(radarFraction(-120) === 1, 'weaker than -100 dBm should clamp to the edge');
  assert(radarFraction(-10) === 0.06, 'a very strong node should stop at 0.06, off the centre dot');
  assert(radarFraction(Number.NaN) === 1, 'a missing rssi should sit on the edge');
  assert(
    JSON.stringify(radarRingFractions([])) === JSON.stringify(ringAt),
    'empty rings should fall back to -50/-70/-90',
  );
  const up = radarPoint(-70, 0);
  const right = radarPoint(-70, 90);
  assert(Math.abs(up.x) < 1e-9 && up.y < 0, 'angle 0 should draw straight up');
  assert(right.x > 0 && Math.abs(right.y) < 1e-9, 'angle 90 should draw to the right (clockwise)');
}

async function verifyRadarFeed() {
  const { parseRadarFeed, readRadarFeed, RADAR_STALE_MS, radarConfigured } = await import('../lib/twin/radar-feed');
  const now = Date.parse('2026-12-03T04:00:10.000Z');
  const feed = {
    rings: [-50, -70, -90],
    scannedAt: '2026-12-03T04:00:05.000Z',
    nodes: [
      { id: 'n1a2b', name: 'My headphones', rssi: -45, angle: 30, owned: true },
      { id: 'n9f00', rssi: -58.4, angle: 400, isNew: true },
      { id: 'AA:BB:CC:00:00:01', rssi: -60, angle: 10 },
      { id: 'n0001', rssi: 'strong', angle: 10 },
      { id: 'n0002', name: 'x'.repeat(80), rssi: -70, angle: 200, owned: 'yes' },
    ],
  };

  const fresh = parseRadarFeed(feed, now);
  assert(fresh.scannedAt === feed.scannedAt, 'a fresh feed should keep its scan time');
  assert(
    JSON.stringify(fresh.nodes.map((n) => n.id)) === JSON.stringify(['n1a2b', 'n9f00', 'n0002']),
    'only nodes with the feed label shape and a numeric rssi should be kept (never a Bluetooth address)',
  );
  assert(fresh.nodes[0].owned === true && fresh.nodes[0].name === 'My headphones', 'owned and name should pass through');
  assert(fresh.nodes[1].rssi === -58 && fresh.nodes[1].angle === 40 && fresh.nodes[1].isNew === true, 'rssi rounds, angle wraps');
  assert(fresh.nodes[2].name?.length === 40 && fresh.nodes[2].owned === undefined, 'a long name is cut and only owned: true counts');

  const stale = parseRadarFeed(feed, now + RADAR_STALE_MS);
  assert(stale.nodes.length === 0 && stale.scannedAt === null, 'a feed older than the stale limit should give an empty radar');
  for (const bad of [null, 'x', { ...feed, scannedAt: 'soon' }, { ...feed, nodes: 'n1a2b' }]) {
    assert(parseRadarFeed(bad, now).nodes.length === 0, 'a malformed feed should give an empty radar');
  }
  const many = { ...feed, nodes: Array.from({ length: 40 }, (_, i) => ({ id: `n${i.toString(16).padStart(4, '0')}`, rssi: -60, angle: i })) };
  assert(parseRadarFeed(many, now).nodes.length === 24, 'at most 24 nodes');
  assert(JSON.stringify(parseRadarFeed({ ...feed, rings: [] }, now).rings) === '[-50,-70,-90]', 'bad rings fall back');

  assert(readRadarFeed(now, null).nodes.length === 0, 'no file configured gives an empty radar');
  assert(readRadarFeed(now, '/feed.json', () => JSON.stringify(feed)).nodes.length === 3, 'the file is read and parsed');
  const missing = readRadarFeed(now, '/feed.json', () => {
    throw new Error('ENOENT');
  });
  assert(missing.nodes.length === 0, 'a missing file gives an empty radar');

  const before = process.env.MOSAICO_RADAR_FILE;
  delete process.env.MOSAICO_RADAR_FILE;
  assert(!radarConfigured(), 'the radar feature is off without MOSAICO_RADAR_FILE');
  process.env.MOSAICO_RADAR_FILE = '~/.mosaico/radar.json';
  assert(radarConfigured(), 'the radar feature is on with MOSAICO_RADAR_FILE');
  if (before === undefined) delete process.env.MOSAICO_RADAR_FILE;
  else process.env.MOSAICO_RADAR_FILE = before;
}

async function verifyFaceMoods() {
  const { FACE_MOODS, faceParams, mixFace, resolveMood } = await import('../lib/twin/face');
  const moods = ['calm', 'busy', 'think', 'alert', 'focus'] as const;
  assert(
    JSON.stringify(Object.keys(FACE_MOODS).sort()) === JSON.stringify([...moods].sort()),
    'the face should define exactly the five contract moods',
  );
  // contracts.md section 2 colours; alert is the only red and the only still mood.
  assert(FACE_MOODS.calm.rgb.join() === '79,168,139', 'calm should be #4fa88b');
  assert(FACE_MOODS.alert.rgb.join() === '224,90,90', 'alert should be red (224, 90, 90)');
  assert(
    moods.every((m) => FACE_MOODS[m].still === (m === 'alert')),
    'only alert should be still',
  );
  assert(FACE_MOODS.think.eyeSquash < 0.5, 'think should narrow the eyes to a slit');
  assert(faceParams('nonsense') === FACE_MOODS.calm, 'an unknown mood should fall back to calm');
  assert(faceParams(undefined) === FACE_MOODS.calm, 'a missing mood should fall back to calm');
  assert(
    faceParams('constructor') === FACE_MOODS.calm && resolveMood('toString') === 'calm',
    'inherited object keys should not count as moods',
  );
  assert(resolveMood('alert') === 'alert', 'resolveMood should keep a known mood');

  const half = mixFace(FACE_MOODS.calm, FACE_MOODS.alert, 0.5);
  assert(Math.abs(half.rgb[0] - (79 + 224) / 2) < 1e-9, 'mixFace should blend the colour');
  assert(Math.abs(half.girth - (0.95 + 0.84) / 2) < 1e-9, 'mixFace should blend the size');
  assert(half.lobes === 5 && half.still, 'mixFace should take the target lobes and stillness');
  assert(
    JSON.stringify(mixFace(FACE_MOODS.calm, FACE_MOODS.busy, 2)) === JSON.stringify(FACE_MOODS.busy),
    'mixFace should clamp past the end to the target',
  );
}

async function verifySignIn() {
  const { createSignInHandler, newLimiterState, MOCK_MEMBER_CODE } = await import('../lib/auth/signin');
  const { GET: session } = await import('../app/api/auth/session/route');
  const { POST: signOut } = await import('../app/api/auth/signout/route');
  const { GET: twin } = await import('../app/api/twin/route');

  const CODES = ['good-code-123', 'admin-token-123', 'locked-code-123', 'down-code-123'];
  let called = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    called++;
    assert(url === 'https://devself.test/whoami', 'sign-in should ask devself /whoami');
    const token = new Headers(init?.headers).get('authorization');
    if (token === 'Bearer good-code-123') return Response.json({ ok: true, role: 'member', name: 'Alice', team: true });
    if (token === 'Bearer admin-token-123') return Response.json({ ok: true, role: 'admin' });
    if (token === 'Bearer locked-code-123') {
      return Response.json({ error: 'locked' }, { status: 429, headers: { 'retry-after': '120' } });
    }
    if (token === 'Bearer down-code-123') throw new Error('network down');
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }) as typeof fetch;

  // Capture every log line, to prove no code is ever written to one.
  const logged: string[] = [];
  const original = { info: console.info, warn: console.warn, error: console.error, log: console.log };
  for (const level of ['info', 'warn', 'error', 'log'] as const) {
    console[level] = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    };
  }
  const env = { url: process.env.DEVSELF_URL, mock: process.env.MOSAICO_MOCK };
  process.env.DEVSELF_URL = 'https://devself.test/';
  delete process.env.MOSAICO_MOCK;

  let t = 1_000_000;
  const cookieOf = (res: Response, name: string) =>
    res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? '';
  const handler = (state = newLimiterState()) => createSignInHandler({ fetchImpl, now: () => t, state });
  type Opts = { cookie?: string; raw?: boolean; headers?: Record<string, string>; host?: string };
  const signInWith = (POST: ReturnType<typeof handler>) => (code: string, opts: Opts = {}) =>
    POST(
      new NextRequest(`http://${opts.host ?? 'localhost:3000'}/api/auth/signin`, {
        method: 'POST',
        body: opts.raw ? code : JSON.stringify({ code }),
        headers: {
          'content-type': 'application/json',
          ...(opts.cookie ? { cookie: opts.cookie } : {}),
          ...(opts.headers ?? {}),
        },
      }),
    );

  try {
    const state = newLimiterState();
    const signIn = signInWith(handler(state));

    const ok = await signIn('good-code-123');
    const okText = await ok.clone().text();
    const sessionCookie = cookieOf(ok, 'mosaico_session');
    assert(ok.status === 200 && (await ok.json()).name === 'Alice', 'a member code should sign in as that member');
    assert(
      /HttpOnly/i.test(sessionCookie) && /SameSite=strict/i.test(sessionCookie),
      'the session cookie should be httpOnly and SameSite=Strict',
    );
    assert(!/;\s*Secure/i.test(sessionCookie), 'Secure should follow NODE_ENV (not production here), not the request');
    assert(
      !sessionCookie.includes('good-code') && !okText.includes('good-code'),
      'the code should not be in the cookie or the body',
    );
    const sessionPair = sessionCookie.split(';')[0];
    const me = await session(
      new NextRequest('http://localhost:3000/api/auth/session', { headers: { cookie: sessionPair } }),
    );
    assert(me.status === 200 && (await me.json()).name === 'Alice', 'the session should survive a reload');

    // Requests that never reach devself.
    const before = called;
    assert((await signIn('{bad', { raw: true })).status === 400, 'a malformed body should be 400');
    assert((await signIn('   ')).status === 400, 'a blank code should be 400');
    assert(
      (await signIn('x', { headers: { 'content-type': 'text/plain' } })).status === 415,
      'a non-JSON content type should be 415 (a cross-site form can only send text/plain)',
    );
    assert(
      (await signIn('x', { headers: { origin: 'https://evil.example' } })).status === 403,
      'a request from another origin should be refused',
    );
    assert(
      (await signIn('x', { headers: { 'sec-fetch-site': 'cross-site' } })).status === 403,
      'a cross-site fetch should be refused',
    );
    assert(
      (await signIn('x', { headers: { origin: 'http://localhost:3000', 'sec-fetch-site': 'same-origin' } })).status === 401,
      'a same-origin request should go through (this one is a wrong code)',
    );
    assert(called === before + 1, 'refused requests should never reach devself');
    state.wrong = 0; // forget that one wrong code for the counts below

    const admin = await signIn('admin-token-123');
    assert(admin.status === 403 && !cookieOf(admin, 'mosaico_session'), 'the admin token should not get a session');
    assert((await signIn('down-code-123')).status === 502, 'devself being down should be a 502');

    // One browser: five wrong codes reach devself, the sixth does not.
    const first = await signIn('wrong-1');
    assert(first.status === 401, 'a wrong code should be refused');
    const browserA = cookieOf(first, 'mosaico_client').split(';')[0];
    assert(browserA, 'the first attempt should mark the browser');
    for (let i = 2; i <= 5; i++) {
      assert((await signIn(`wrong-${i}`, { cookie: browserA })).status === 401, `wrong code ${i} should be refused`);
    }
    const callsAfterFive = called;
    const sixth = await signIn('wrong-6', { cookie: browserA });
    assert(sixth.status === 429 && called === callsAfterFive, 'the 6th rapid wrong code should be refused without calling devself');
    assert(Number(sixth.headers.get('retry-after')) > 0, 'the refusal should say when to retry');

    // In total: 7 wrong codes since the last success, then nobody reaches devself.
    const b1 = await signIn('wrong-b1');
    const browserB = cookieOf(b1, 'mosaico_client').split(';')[0];
    assert((await signIn('wrong-b2', { cookie: browserB })).status === 401, 'the 7th wrong code in total still reaches devself');
    const callsAtSeven = called;
    assert((await signIn('good-code-123', { cookie: browserB })).status === 429 && called === callsAtSeven, 'past 7 wrong codes nobody should reach devself');

    // devself's count never decays, so neither does this one.
    t += 16 * 60 * 1000;
    assert(
      (await signIn('good-code-123', { cookie: browserA })).status === 429 && called === callsAtSeven,
      'waiting 15 minutes should not reset the shared count (devself does not decay it)',
    );

    // A successful sign-in resets the count, as devself does.
    // Read through a function, so TypeScript doesn't narrow the count after each assert.
    const wrongIn = (st: { wrong: number }) => st.wrong;
    const resetState = newLimiterState();
    const signIn2 = signInWith(handler(resetState));
    for (let i = 0; i < 4; i++) await signIn2(`wrong-r${i}`);
    assert(wrongIn(resetState) === 4, 'wrong codes should be counted');
    assert((await signIn2('good-code-123')).status === 200 && wrongIn(resetState) === 0, 'a successful sign-in should reset the count');

    // An observed devself lock: refuse without calling until it ends, then the count resets.
    const lockState = newLimiterState();
    lockState.wrong = 6;
    const signIn3 = signInWith(handler(lockState));
    const locked = await signIn3('locked-code-123');
    assert(locked.status === 429 && locked.headers.get('retry-after') === '120', 'the devself lockout should pass through');
    const callsAtLock = called;
    assert((await signIn3('good-code-123')).status === 429 && called === callsAtLock, 'during the lock devself should not be asked');
    t += 121 * 1000;
    assert((await signIn3('good-code-123')).status === 200 && wrongIn(lockState) === 0, 'after the lock ends the count should reset');

    // Sign out: refused cross-site; otherwise ends the session.
    const crossOut = await signOut(
      new NextRequest('http://localhost:3000/api/auth/signout', {
        method: 'POST',
        headers: { cookie: sessionPair, origin: 'https://evil.example' },
      }),
    );
    assert(crossOut.status === 403, 'a cross-site sign-out should be refused');
    const out = await signOut(
      new NextRequest('http://localhost:3000/api/auth/signout', { method: 'POST', headers: { cookie: sessionPair } }),
    );
    assert(out.status === 200 && /Max-Age=0/i.test(cookieOf(out, 'mosaico_session')), 'sign out should clear the cookie');
    const after = await session(
      new NextRequest('http://localhost:3000/api/auth/session', { headers: { cookie: sessionPair } }),
    );
    assert(after.status === 401, 'after sign out the session should be gone');

    const gated = await twin(new NextRequest('http://localhost:3000/api/twin'));
    assert(gated.status === 401, 'gated routes should answer 401 without a session');

    // Mock mode: only with no DEVSELF_URL, and only on this machine's loopback address.
    delete process.env.DEVSELF_URL;
    const mockSignIn = signInWith(handler());
    assert((await mockSignIn(MOCK_MEMBER_CODE)).status === 503, 'without DEVSELF_URL or mock mode sign-in should be unavailable');
    process.env.MOSAICO_MOCK = '1';
    const mocked = await mockSignIn(MOCK_MEMBER_CODE);
    assert(mocked.status === 200 && (await mocked.json()).name === 'Mock member', 'mock mode should accept the mock code on localhost');
    assert(
      (await mockSignIn(MOCK_MEMBER_CODE, { host: '192.168.1.5:3000' })).status === 503,
      'the mock code should not work from the shared network',
    );

    const all = logged.join('\n');
    assert(!CODES.some((c) => all.includes(c)) && !/wrong-(\d|b\d|r\d)/.test(all), 'no code should appear in a log line');
  } finally {
    Object.assign(console, original);
    if (env.url === undefined) delete process.env.DEVSELF_URL;
    else process.env.DEVSELF_URL = env.url;
    if (env.mock === undefined) delete process.env.MOSAICO_MOCK;
    else process.env.MOSAICO_MOCK = env.mock;
  }
}

async function verifySignInRaceAndGates() {
  const { createSignInHandler, newLimiterState } = await import('../lib/auth/signin');

  // Wrong codes sent at the same moment must not get past the limits together.
  let called = 0;
  const slowWrong = (async () => {
    called++;
    await new Promise((r) => setTimeout(r, 20));
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }) as typeof fetch;
  const quiet = { warn: console.warn, info: console.info, error: console.error };
  console.warn = console.info = console.error = () => {};
  const env = process.env.DEVSELF_URL;
  process.env.DEVSELF_URL = 'https://devself.test';
  try {
    const POST = createSignInHandler({ fetchImpl: slowWrong, now: () => 5_000_000, state: newLimiterState() });
    const attempt = (i: number, cookie?: string) =>
      POST(
        new NextRequest('http://localhost:3000/api/auth/signin', {
          method: 'POST',
          body: JSON.stringify({ code: `race-${i}` }),
          headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        }),
      );
    const browser = 'mosaico_client=race-browser-0000000001';
    const oneBrowser = await Promise.all(Array.from({ length: 8 }, (_, i) => attempt(i, browser)));
    assert(called === 5, `8 simultaneous wrong codes from one browser should reach devself 5 times, not ${called}`);
    assert(oneBrowser.filter((r) => r.status === 429).length === 3, 'the other 3 should be refused');

    called = 0;
    const POST2 = createSignInHandler({ fetchImpl: slowWrong, now: () => 5_000_000, state: newLimiterState() });
    const many = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        POST2(
          new NextRequest('http://localhost:3000/api/auth/signin', {
            method: 'POST',
            body: JSON.stringify({ code: `race-b${i}` }),
            headers: { 'content-type': 'application/json', cookie: `mosaico_client=race-browser-${String(i).padStart(10, '0')}` },
          }),
        ),
      ),
    );
    assert(called === 7, `10 simultaneous wrong codes from 10 browsers should reach devself 7 times, not ${called}`);
    assert(many.filter((r) => r.status === 429).length === 3, 'the rest should be refused');
  } finally {
    Object.assign(console, quiet);
    if (env === undefined) delete process.env.DEVSELF_URL;
    else process.env.DEVSELF_URL = env;
  }

  // The voice-agent routes refuse without a session, before touching Agora.
  const { GET: token } = await import('../app/api/generate-agora-token/route');
  const { POST: invite } = await import('../app/api/invite-agent/route');
  const { POST: stop } = await import('../app/api/stop-conversation/route');
  let agora = 0;
  const saved = {
    build: RtcTokenBuilder.buildTokenWithRtm,
    session: Agent.prototype.createSession,
    stop: AgoraClient.prototype.stopAgent,
  };
  RtcTokenBuilder.buildTokenWithRtm = (() => {
    agora++;
    return 'x';
  }) as typeof RtcTokenBuilder.buildTokenWithRtm;
  Agent.prototype.createSession = (() => {
    agora++;
    return { start: async () => 'x' };
  }) as unknown as typeof Agent.prototype.createSession;
  AgoraClient.prototype.stopAgent = (async () => {
    agora++;
  }) as typeof AgoraClient.prototype.stopAgent;
  try {
    const anon = [
      await token(new NextRequest('http://localhost:3000/api/generate-agora-token?uid=1&channel=c')),
      await invite(
        new NextRequest('http://localhost:3000/api/invite-agent', {
          method: 'POST',
          body: JSON.stringify({ requester_id: '1', channel_name: 'c' }),
        }),
      ),
      await stop(
        new NextRequest('http://localhost:3000/api/stop-conversation', {
          method: 'POST',
          body: JSON.stringify({ agent_id: 'a' }),
        }),
      ),
    ];
    for (const res of anon) {
      assert(res.status === 401 && (await getJson(res)).error === 'Sign in first.', 'a voice-agent route should answer 401 without a session');
    }
    assert(agora === 0, 'no Agora call should happen without a session');
  } finally {
    RtcTokenBuilder.buildTokenWithRtm = saved.build;
    Agent.prototype.createSession = saved.session;
    AgoraClient.prototype.stopAgent = saved.stop;
  }
}

async function verifyDevicePoller() {
  const { createPoller } = await import('../lib/device/poller');
  let clock = 0;
  let boardEvents: { seq: number; type: string }[] = [{ seq: 1, type: 'aimed' }, { seq: 2, type: 'voice' }];
  let uptime = 100;
  let down = false;
  const urls: string[] = [];
  const board = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (down) throw new Error('no answer');
    const since = Number(new URL(url).searchParams.get('since') ?? 0);
    const events = boardEvents.filter((e) => e.seq > since);
    return Response.json({ uptime, face: { mood: 'calm' }, ...(events.length ? { events } : {}) });
  }) as typeof fetch;
  const poller = createPoller('http://device.test', board, { now: () => clock, pollMs: 3_600_000, minGapMs: 1000 });
  try {
    // Many readers at once make one read of the board, and each gets the events after its own `since`.
    const [a, b, c] = await Promise.all([poller.read(), poller.read(1), poller.read(2)]);
    assert(urls.length === 1, `readers at the same moment should share one read of the device, saw ${urls.length}`);
    assert((a?.events as unknown[]).length === 2 && (b?.events as unknown[]).length === 1 && !('events' in c!), 'each reader should get the events after its own since');
    await poller.read();
    assert(urls.length === 1, 'a fresh copy should be served without reading the device again');

    // A stale copy is refreshed, asking only for events not yet seen.
    clock += 7000;
    boardEvents = [...boardEvents, { seq: 3, type: 'aimed' }];
    const later = await poller.read(2);
    assert(urls[urls.length - 1].endsWith('?since=2'), 'the device should be asked only for events after the last one seen');
    assert((later?.events as { seq: number }[])[0].seq === 3, 'a new event should reach a reader');

    // No answer: the stale copy is not passed off as the device's state.
    clock += 7000;
    down = true;
    assert((await poller.read()) === null, 'a device that stops answering should give no state');
    const failedReads = urls.length;
    for (let i = 0; i < 5; i++) await poller.read();
    assert(urls.length === failedReads, 'readers must not each retry a device that is off: one try per second at most');
    clock += 1000;
    await poller.read();
    assert(urls.length === failedReads + 1, 'a device that is off should be tried again after a second');

    // A restart starts the event numbers again; old events are dropped, new ones are read from the start.
    down = false;
    uptime = 5;
    boardEvents = [{ seq: 1, type: 'voice' }];
    clock += 1000;
    await poller.read();
    clock += 7000;
    const fresh = await poller.read();
    assert(urls[urls.length - 1].endsWith('/state'), 'after a restart the device should be read from the start');
    assert((fresh?.events as { seq: number }[]).length === 1 && fresh?.uptime === 5, 'after a restart only the new events should be kept');
  } finally {
    poller.stop();
  }
}

async function verifyDeviceProxy() {
  const { createDeviceHandlers, normalizeDeviceState, readDeviceTwin } = await import('../lib/device/client');

  // Normalisation: missing stays missing, unknown mood is calm, wrong types are dropped.
  const raw = {
    device: { online: true },
    face: { mood: 'focus' },
    environment: {
      motion: { detected: true },
      light: { percent: 61, raw: 2480 },
      pose: 'lifted',
      accel: { x: 0.1, y: 0, z: 0.98 },
      heading: 212,
    },
    events: [{ seq: 4, type: 'lifted', at: 123 }],
    view: 'face',
    uptime: 99,
  };
  const n = normalizeDeviceState(raw);
  assert(n, 'a device state should normalise');
  assert(n.device.battery === null && n.device.operator === null, 'missing battery and operator should be unknown');
  assert(n.face.mood === 'focus', 'a known mood should pass through');
  assert(
    JSON.stringify(Object.keys(n.environment).sort()) === JSON.stringify(['accel', 'heading', 'light', 'motion', 'pose']),
    'present environment fields should pass through',
  );
  assert(!('raw' in (n.environment.light ?? {})), 'only contract fields should reach the twin');
  const odd = normalizeDeviceState({ face: { mood: 'constructor' }, environment: { heading: '90', pose: 'flying', light: {} } });
  assert(odd?.face.mood === 'calm', 'an unknown mood should be calm');
  assert(odd && Object.keys(odd.environment).length === 0, 'wrong types should be dropped');
  assert(normalizeDeviceState('nope') === null && normalizeDeviceState(null) === null, 'a non-object is not a state');

  const env = { base: process.env.DEVICE_BASE_URL, mock: process.env.MOSAICO_MOCK };
  const restore = () => {
    if (env.base === undefined) delete process.env.DEVICE_BASE_URL;
    else process.env.DEVICE_BASE_URL = env.base;
    if (env.mock === undefined) delete process.env.MOSAICO_MOCK;
    else process.env.MOSAICO_MOCK = env.mock;
  };

  const seen: { url: string; init?: RequestInit }[] = [];
  let mode: 'ok' | 'down' = 'ok';
  const fakeDevice = (async (url: string, init?: RequestInit) => {
    seen.push({ url, init });
    if (mode === 'down') throw new DOMException('timed out', 'TimeoutError');
    if (url.endsWith('/api/lua/twin/state') || url.includes('/api/lua/twin/state?')) return Response.json(raw);
    if (url.endsWith('/files/captures/latest.jpg')) {
      return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { 'content-type': 'image/jpeg' } });
    }
    if (url.endsWith('/api/lua/twin/face')) return new Response(null, { status: 204 });
    if (url.endsWith('/api/lua/twin/view')) return new Response('<script>x</script>', { headers: { 'content-type': 'text/html' } });
    if (url.endsWith('/api/lua/twin/clear')) return Response.json({ ok: false, error: 'ui job not running' }, { status: 503 });
    return Response.json({ ok: true });
  }) as typeof fetch;

  const { GET, POST } = createDeviceHandlers(fakeDevice);
  const ctx = (path: string) => ({ params: Promise.resolve({ path: path.split('/') }) });
  const req = (path: string, init: ConstructorParameters<typeof NextRequest>[1] = {}, session = true) =>
    new NextRequest(`http://localhost:3000/api/device/${path}`, session ? withSession(init) : init);

  try {
    process.env.DEVICE_BASE_URL = 'http://device.test/';
    delete process.env.MOSAICO_MOCK;

    // The twin from the device.
    const twin = await readDeviceTwin(fakeDevice);
    assert(twin?.source === 'device', 'with a device the twin source should be "device"');
    assert(twin.face.mood === 'focus' && twin.environment.heading === 212, 'the twin should carry the device state');
    assert(twin.radar.nodes.length === 0 && twin.verdict === null, 'radar and verdict should not mix in mock values');
    const live = { rings: [-50, -70, -90], nodes: [{ id: 'n1a2b', rssi: -50, angle: 0 }], scannedAt: '2026-12-03T04:00:00.000Z' };
    const withFeed = await readDeviceTwin(fakeDevice, () => new Date(), () => live);
    assert(withFeed?.radar.nodes[0]?.id === 'n1a2b', "the device's twin should carry the Mac's radar feed");
    const failing = (async () => Response.json({ ok: false }, { status: 503 })) as typeof fetch;
    assert((await readDeviceTwin(failing)) === null, 'a device error should give no twin (the route then serves the mock)');
    mode = 'down';
    assert((await readDeviceTwin(fakeDevice)) === null, 'a device that does not answer should give no twin');
    mode = 'ok';

    // Gating and the allowlist.
    assert((await GET(req('state', {}, false), ctx('state'))).status === 401, 'the proxy should need a session');
    const before = seen.length;
    assert((await GET(req('files/secret'), ctx('files/secret'))).status === 404, 'routes outside the contract should be 404');
    assert((await GET(req('x'), ctx('../../admin'))).status === 404, 'path tricks should be 404');
    assert((await GET(req('constructor'), ctx('constructor'))).status === 404, 'inherited keys should not be routes');
    assert((await GET(req('face'), ctx('face'))).status === 405, 'the wrong method should be 405');
    assert(seen.length === before, 'refused requests should never reach the device');

    // Forwarding: only the JSON body, with no cookies or credentials.
    const face = await POST(
      req('face', { method: 'POST', body: '{ "mood" : "alert" }', headers: { authorization: 'Bearer leak' } }),
      ctx('face'),
    );
    const sent = seen[seen.length - 1];
    assert(face.status === 204 && sent.url === 'http://device.test/api/lua/twin/face', 'POST face should reach the device');
    assert(sent.init?.body === '{"mood":"alert"}', 'the JSON body should be forwarded as compact JSON');
    const sentHeaders = new Headers(sent.init?.headers);
    assert(!sentHeaders.has('cookie') && !sentHeaders.has('authorization'), 'no cookie or credential should reach the device');

    const state = await GET(req('state?since=3&x=1'), ctx('state'));
    assert(state.status === 200 && seen[seen.length - 1].url.endsWith('/api/lua/twin/state?since=3'), 'state should pass only ?since');
    await GET(req('state?since=../x'), ctx('state'));
    assert(seen[seen.length - 1].url.endsWith('/api/lua/twin/state'), 'a non-numeric since should not be forwarded');
    const html = await POST(req('view', { method: 'POST', body: '{"view":"radar"}' }), ctx('view'));
    assert(
      html.headers.get('content-type') === 'application/octet-stream' && html.headers.get('x-content-type-options') === 'nosniff',
      'an unexpected content type from the device should never be served as HTML',
    );
    const busy = await POST(req('clear', { method: 'POST' }), ctx('clear'));
    assert(busy.status === 503, 'the device error status should pass through');
    assert((await POST(req('voice/clip-3.wav', { method: 'POST' }), ctx('voice/clip-3.wav'))).status === 405, 'clips are GET only');
    const clip = await GET(req('voice/clip-12.wav'), ctx('voice/clip-12.wav'));
    assert(clip.status === 200 && seen[seen.length - 1].url === 'http://device.test/files/voice/clip-12.wav', 'a voice clip should be fetched from /files/voice');
    assert((await GET(req('x'), ctx('voice/clip-1.wav/../../x'))).status === 404, 'only exact clip names should pass');
    assert((await GET(req('x'), ctx('voice/notes.txt'))).status === 404, 'other files under voice/ should be 404');
    const say = await POST(req('say', { method: 'POST', body: '{"url":"http://mac.local:8080/r.mp3"}' }), ctx('say'));
    assert(say.status === 200 && seen[seen.length - 1].url === 'http://device.test/api/lua/twin/say', 'say should reach the device');
    const jpeg = await GET(req('capture/latest'), ctx('capture/latest'));
    assert(
      jpeg.headers.get('content-type') === 'image/jpeg' && (await jpeg.arrayBuffer()).byteLength === 3,
      'the capture JPEG should come through as bytes',
    );
    assert((await POST(req('face', { method: 'POST', body: '{nope' }), ctx('face'))).status === 400, 'a non-JSON body should be 400');
    assert(
      (await POST(req('radar', { method: 'POST', body: JSON.stringify({ pad: 'x'.repeat(17_000) }) }), ctx('radar'))).status === 413,
      'a body over 16 KB should be 413',
    );
    assert(
      (await POST(req('radar', { method: 'POST', body: JSON.stringify({ pad: '\u00e9'.repeat(9_000) }) }), ctx('radar'))).status === 413,
      'the 16 KB limit should count bytes, not characters',
    );
    mode = 'down';
    assert((await GET(req('ping'), ctx('ping'))).status === 502, 'a device that does not answer should be 502');
    mode = 'ok';

    // Mock mode: no network at all.
    process.env.MOSAICO_MOCK = '1';
    const calls = seen.length;
    const mockState = await getJson(await GET(req('state'), ctx('state')));
    assert(isMockFace(mockState), 'mock state should answer mock device parts');
    assert((await POST(req('face', { method: 'POST', body: '{"mood":"calm"}' }), ctx('face'))).status === 204, 'mock posts should be 204');
    assert((await POST(req('capture', { method: 'POST' }), ctx('capture'))).status === 503, 'mock capture should be 503');
    assert((await readDeviceTwin(fakeDevice)) === null, 'mock mode should not read the device');
    assert(seen.length === calls, 'mock mode should never call the device');
  } finally {
    restore();
  }
}

function isMockFace(body: Record<string, unknown>) {
  const face = body.face as { mood?: string } | undefined;
  return typeof face?.mood === 'string' && typeof body.device === 'object';
}

async function verifyTeamRoutes() {
  const { createTeamHandlers } = await import('../lib/team/devself');
  const { createSession, SESSION_COOKIE: COOKIE, getSession } = await import('../lib/auth/session');

  let answer: 'ok' | '401' | '403' | '429' | 'down' | '500' = 'ok';
  const seen: { url: string; auth: string | null }[] = [];
  const fakeDevself = (async (url: string, init?: RequestInit) => {
    seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
    if (answer === 'down') throw new Error('network down');
    if (answer !== 'ok') {
      return Response.json({ error: 'x' }, { status: Number(answer), headers: answer === '429' ? { 'retry-after': '30' } : {} });
    }
    if (url.endsWith('/me')) {
      return Response.json({
        ok: true,
        name: 'Alice',
        projects: [
          { id: 'p1', kind: 'hackathon', title: 'Mosaico', status: 'active', deadline: '2026-11-30', role: 'lead', repos: ['https://github.com/x/y'], progress: { done: 3 } },
          { id: '', title: 'no id' },
        ],
      });
    }
    return Response.json({
      ok: true,
      configured: true,
      reachable: true,
      events: [
        { date: '2026-11-27', title: 'Already over' },
        { date: '2026-11-26', end: '2026-11-29', title: 'Still running' },
        { date: '2026-12-05', what: 'Admin special', href: 'javascript:alert(1)' },
        { date: '2026-11-29', title: 'Tomorrow', href: 'https://example.com/e' },
        { date: 'soon', title: 'Bad date' },
      ],
    });
  }) as typeof fetch;

  const { projects, events } = createTeamHandlers({ fetchImpl: fakeDevself, now: () => new Date('2026-11-28T09:00:00Z') });
  const sid = createSession('Alice', 'alice-code-123');
  const signedIn = (path: string) =>
    new NextRequest(`http://localhost:3000/api/team/${path}`, { headers: { cookie: `${COOKIE}=${sid}` } });
  const env = { url: process.env.DEVSELF_URL, mock: process.env.MOSAICO_MOCK };
  process.env.DEVSELF_URL = 'https://devself.test/';
  delete process.env.MOSAICO_MOCK;

  try {
    assert((await projects(new NextRequest('http://localhost:3000/api/team/projects'))).status === 401, 'team routes should need a session');

    const p = await projects(signedIn('projects'));
    const pBody = await p.json();
    assert(p.status === 200 && seen[0].url === 'https://devself.test/me', 'projects should come from devself /me');
    assert(seen[0].auth === 'Bearer alice-code-123', "devself should be asked with the member's own code");
    assert(pBody.projects.length === 1 && pBody.projects[0].title === 'Mosaico', 'only valid projects should pass');
    assert(!('repos' in pBody.projects[0]) && !('progress' in pBody.projects[0]), 'only what the panel shows should pass');
    assert(!JSON.stringify(pBody).includes('alice-code'), 'the code should never be returned');

    const e = await events(signedIn('events'));
    const titles = (await e.json()).events.map((x: { title: string }) => x.title);
    assert(
      JSON.stringify(titles) === JSON.stringify(['Still running', 'Tomorrow', 'Admin special']),
      `events should be the coming ones, soonest first: got ${titles}`,
    );

    answer = '403';
    const notTeam = await projects(signedIn('projects'));
    assert(notTeam.status === 403 && /team members only/.test((await notTeam.json()).error), 'a devself 403 should say team members only');
    answer = '429';
    const busy = await events(signedIn('events'));
    assert(busy.status === 429 && busy.headers.get('retry-after') === '30', 'a devself 429 should pass through');
    answer = '500';
    assert((await events(signedIn('events'))).status === 502, 'other devself errors should be 502');
    answer = 'down';
    assert((await events(signedIn('events'))).status === 502, 'devself being down should be 502');
    answer = '401';
    const revoked = await projects(signedIn('projects'));
    assert(revoked.status === 401 && getSession(sid) === null, 'a code devself no longer accepts should end the session');

    // Mock mode with no DEVSELF_URL: fixed data, no network. Neither set: 503.
    const calls = seen.length;
    const sid2 = createSession('Mock member', 'mock-member-code');
    const mockReq = (path: string) =>
      new NextRequest(`http://localhost:3000/api/team/${path}`, { headers: { cookie: `${COOKIE}=${sid2}` } });
    delete process.env.DEVSELF_URL;
    assert((await projects(mockReq('projects'))).status === 503, 'with no DEVSELF_URL and no mock mode it should be 503');
    process.env.MOSAICO_MOCK = '1';
    const mp = await (await projects(mockReq('projects'))).json();
    const me = await (await events(mockReq('events'))).json();
    assert(mp.projects.length > 0 && me.events.length > 0, 'mock mode should answer mock team data');
    assert(me.events.every((x: { date: string }) => x.date > '2026-11-28'), 'mock events should be dated after today');
    assert(seen.length === calls, 'mock mode should never call devself');
  } finally {
    if (env.url === undefined) delete process.env.DEVSELF_URL;
    else process.env.DEVSELF_URL = env.url;
    if (env.mock === undefined) delete process.env.MOSAICO_MOCK;
    else process.env.MOSAICO_MOCK = env.mock;
  }
}

async function verifyDeviceVoiceBridge() {
  const { newVoiceEvents, encodeWav } = await import('../lib/device/voice');
  const { createAudioHandlers } = await import('../lib/device/audio-routes');
  const { putAudio, getAudio } = await import('../lib/device/audio-store');

  // Events: the first poll only sets the cursor; later voice events are played in order.
  const old = { uptime: 100, events: [{ seq: 3, type: 'voice', path: '/voice/clip-1.wav' }] };
  const first = newVoiceEvents(old, null);
  assert(first.clips.length === 0 && first.cursor.seq === 3, 'clips from before the call should not be played');
  const next = newVoiceEvents(
    {
      uptime: 140,
      events: [
        { seq: 5, type: 'voice', path: '/voice/clip-3.wav' },
        { seq: 4, type: 'voice', path: '/voice/clip-2.wav' },
        { seq: 6, type: 'lifted' },
        { seq: 7, type: 'voice', path: '/files/../secret.wav' },
      ],
    },
    first.cursor,
  );
  assert(
    JSON.stringify(next.clips) === JSON.stringify(['/voice/clip-2.wav', '/voice/clip-3.wav']),
    `new voice clips should play in order, and odd paths never: got ${next.clips}`,
  );
  assert(next.cursor.seq === 7, 'the cursor should move past every event seen');
  const rebooted = newVoiceEvents({ uptime: 5, events: [{ seq: 1, type: 'voice', path: '/voice/clip-1.wav' }] }, next.cursor);
  assert(
    rebooted.clips.length === 1 && rebooted.cursor.seq === 1,
    'after a device restart (lower uptime) its new events should still play',
  );
  assert(newVoiceEvents({}, next.cursor).clips.length === 0, 'no events means no clips');

  // WAV: mono 16-bit PCM, downsampled 48 kHz -> 16 kHz.
  const tone = new Float32Array(4800).map((_, i) => Math.sin(i / 10) * 0.5);
  const wav = encodeWav([tone.subarray(0, 2400), tone.subarray(2400)], 48000);
  const view = new DataView(wav.buffer);
  const tag = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
  assert(tag(0) === 'RIFF' && tag(8) === 'WAVE' && tag(12) === 'fmt ' && tag(36) === 'data', 'the WAV header should be valid');
  assert(view.getUint16(22, true) === 1 && view.getUint32(24, true) === 16000, 'the WAV should be mono at 16 kHz');
  assert(view.getUint32(40, true) === 1600 * 2 && wav.byteLength === 44 + 3200, '0.1 s at 16 kHz should be 1600 samples');
  const silent = encodeWav([new Float32Array(0)], 48000);
  assert(silent.byteLength === 44, 'no audio should give an empty but valid WAV');

  // Audio routes.
  const env = { base: process.env.DEVICE_BASE_URL, mock: process.env.MOSAICO_MOCK, lan: process.env.MOSAICO_LAN_URL };
  const said: { url: string; body: string }[] = [];
  const fakeDevice = (async (url: string, init?: RequestInit) => {
    said.push({ url, body: String(init?.body) });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  // The WAV path: no converter (as when ffmpeg is missing).
  const { POST, GET } = createAudioHandlers(fakeDevice, async () => null);
  const upload = (body: BodyInit, type = 'audio/wav', session = true) =>
    POST(
      new NextRequest('http://localhost:3000/api/device/audio', {
        method: 'POST',
        body,
        ...(session ? withSession({ headers: { 'content-type': type } }) : { headers: { 'content-type': type } }),
      }),
    );
  const fetchAudio = (file: string) =>
    GET(new NextRequest(`http://localhost:3000/api/device/audio/${file}`), { params: Promise.resolve({ file }) });

  try {
    process.env.DEVICE_BASE_URL = 'http://device.test';
    process.env.MOSAICO_LAN_URL = 'http://192.168.43.10:3000/';
    delete process.env.MOSAICO_MOCK;

    assert((await upload(wav as BodyInit, 'audio/wav', false)).status === 401, 'uploading should need a session');
    assert((await upload('hello', 'text/plain')).status === 415, 'only audio/wav should be accepted');
    assert((await upload('not a wav file at all, not even close to one'.repeat(2))).status === 415, 'a body that is not WAV should be refused');
    assert((await upload(new Uint8Array(3 * 1024 * 1024 + 1) as BodyInit)).status === 413, 'over 3 MB should be refused');

    const res = await upload(wav as BodyInit);
    const body = await getJson(res);
    assert(res.status === 200 && body.sent === true, 'a WAV upload should be stored and sent to the device');
    assert(
      body.url === `http://192.168.43.10:3000/api/device/audio/${body.id}.wav`,
      'the device should be given the reply at the Mac address on the shared network',
    );
    assert(said.length === 1 && said[0].url === 'http://device.test/api/lua/twin/say', 'the device should be told to say it');
    assert(JSON.parse(said[0].body).url === body.url, 'say should carry the reply URL');
    assert(String(body.id).length === 22, 'the id should be 128 random bits');

    const got = await fetchAudio(`${body.id}.wav`);
    assert(
      got.status === 200 && got.headers.get('content-type') === 'audio/wav' && (await got.arrayBuffer()).byteLength === wav.byteLength,
      'the device should be able to fetch the reply without a session',
    );
    assert((await fetchAudio('AAAAAAAAAAAAAAAAAAAAAA.wav')).status === 404, 'an unknown id should be 404');
    assert((await fetchAudio('../../etc.wav')).status === 404, 'a malformed id should be 404');
    assert((await fetchAudio(`${body.id}.mp3`)).status === 404, 'only .wav should be served');

    // The MP3 path: with a converter, the device is given an .mp3 and the WAV is not kept.
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0xff, 0xfb]);
    const withMp3 = createAudioHandlers(fakeDevice, async () => fakeMp3);
    const mp3Res = await withMp3.POST(
      new NextRequest('http://localhost:3000/api/device/audio', {
        method: 'POST',
        body: wav as BodyInit,
        ...withSession({ headers: { 'content-type': 'audio/wav' } }),
      }),
    );
    const mp3Body = await getJson(mp3Res);
    assert(
      mp3Res.status === 200 && mp3Body.url === `http://192.168.43.10:3000/api/device/audio/${mp3Body.id}.mp3`,
      'with a converter the device should be sent an .mp3 (it cannot play WAV)',
    );
    const mp3Got = await withMp3.GET(
      new NextRequest(`http://localhost:3000/api/device/audio/${mp3Body.id}.mp3`),
      { params: Promise.resolve({ file: `${mp3Body.id}.mp3` }) },
    );
    assert(
      mp3Got.status === 200 && mp3Got.headers.get('content-type') === 'audio/mpeg' && (await mp3Got.arrayBuffer()).byteLength === fakeMp3.byteLength,
      'the .mp3 should be served as audio/mpeg',
    );
    assert((await fetchAudio(`${mp3Body.id}.wav`)).status === 404, 'an MP3 reply should not be served as .wav');
    said.length = 1;

    const expiring = putAudio(new Uint8Array([1]), 0);
    assert(getAudio(expiring, 1000) !== null && getAudio(expiring, 5 * 60 * 1000 + 1) === null, 'a reply should expire after 5 minutes');

    delete process.env.MOSAICO_LAN_URL;
    const noLan = await getJson(await upload(wav as BodyInit));
    assert(noLan.sent === false && noLan.url === null && said.length === 1, 'without MOSAICO_LAN_URL the device is not told');
    process.env.MOSAICO_LAN_URL = 'http://192.168.43.10:3000';
    process.env.MOSAICO_MOCK = '1';
    const mock = await getJson(await upload(wav as BodyInit));
    assert(mock.sent === false && said.length === 1, 'mock mode should never call the device');
  } finally {
    for (const [k, v] of [['DEVICE_BASE_URL', env.base], ['MOSAICO_MOCK', env.mock], ['MOSAICO_LAN_URL', env.lan]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function verifyBarcodeLookup() {
  const { createBarcodeHandler, toFoodItem } = await import('../lib/food/barcode');
  const product = {
    product_name: 'Chocolate malt drink',
    brands: 'Example, Example Group',
    serving_size: '28 g',
    nutriments: { 'energy-kcal_100g': 430, 'energy-kcal_serving': 120.4 },
  };
  const calls: string[] = [];
  // A function, so TypeScript doesn't narrow the count after each assert.
  const made = () => calls.length;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    const ua = new Headers(init?.headers).get('user-agent') ?? '';
    assert(/^Mosaico\//.test(ua) && !ua.includes('@'), 'OFF calls should name the app, with no email');
    if (url.includes('/95560000000000')) return new Response('{}', { status: 500 });
    if (url.includes('/95560000000017')) return new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
    if (url.includes('/95560000000024')) return Response.json({ status: 0 });
    if (url.includes('/9556001234567?')) {
      return Response.json({ status: 1, product });
    }
    return Response.json({ status: 0, status_verbose: 'product not found' }, { status: 404 });
  }) as typeof fetch;
  let t = 0;
  const GET = createBarcodeHandler({ fetchImpl, now: () => t, maxPerMinute: 3 });
  const call = (code: string) =>
    GET(new NextRequest(`http://localhost:3000/api/food/barcode/${code}`), {
      params: Promise.resolve({ code }),
    });

  const first = await call('9556001234567');
  const item = await getJson(first);
  assert(first.status === 200, 'a known barcode should return 200');
  assert(first.headers.get('x-cache') === 'miss', 'the first lookup should be a cache miss');
  assert(item.name === 'Chocolate malt drink' && item.brand === 'Example', 'name and first brand should map');
  assert(item.kcalPerServing === 120.4 && item.kcalPer100g === 430, 'kcal should map from OFF nutriments');
  assert(item.servingSize === '28 g' && item.source === 'openfoodfacts', 'serving size and source should map');
  assert(calls[0].includes('fields=product_name,brands,nutriments,serving_size,labels_tags'), 'only contract fields');

  const second = await call('9556001234567');
  assert(second.headers.get('x-cache') === 'hit' && made() === 1, 'a second lookup should come from the cache');

  const unknown = await call('12345670');
  const unknownBody = await getJson(unknown);
  assert(unknown.status === 404, 'an unknown barcode should return 404');
  assert(String(unknownBody.error).includes('12345670'), 'the 404 should name the barcode');
  const unknownAgain = await call('12345670');
  assert(unknownAgain.status === 404 && made() === 2, 'a miss should be cached too');

  const bad = await call('abc123');
  assert(bad.status === 400 && made() === 2, 'a non-numeric code should be rejected before any call');

  const broken = await call('95560000000000');
  assert(broken.status === 502, 'an upstream failure should return 502');
  t += 61_000;
  const upstreamBusy = await call('95560000000017');
  assert(
    upstreamBusy.status === 503 && upstreamBusy.headers.get('retry-after') === '30',
    'an upstream 429 should become 503 with its Retry-After',
  );
  const statusZero = await call('95560000000024');
  assert(statusZero.status === 404, 'OFF answering 200 with status 0 should be a 404');
  t += 61_000;

  await call('40000001');
  await call('40000002');
  await call('40000003');
  const limited = await call('40000000');
  assert(limited.status === 503 && made() === 8, 'past the per-minute limit it should not call OFF');
  assert(Number(limited.headers.get('retry-after')) > 0, 'a 503 should say when to retry');
  t += 61_000;
  const later = await call('40000000');
  assert(later.status === 404 && made() === 9, 'the limit should reset after a minute');

  const blank = toFoodItem('12345670', { nutriments: { 'energy-kcal_100g': ' ', energy_100g: '' } });
  assert(blank.kcalPer100g === undefined, 'a blank energy field should be unknown, not 0 kcal');
  const kj = toFoodItem('12345670', { nutriments: { energy_100g: 1800 } });
  assert(kj.kcalPer100g === 430.2 && kj.name === 'Product 12345670', 'kJ should convert to kcal; a nameless product gets a label');

  const originalMock = process.env.MOSAICO_MOCK;
  process.env.MOSAICO_MOCK = '1';
  try {
    const mocked = await call('0000000000000');
    assert(mocked.status === 200 && mocked.headers.get('x-cache') === 'mock', 'mock mode should serve the mock product');
    const other = await call('3017620422003');
    assert(other.status === 404 && other.headers.get('x-cache') === 'mock', 'mock mode should 404 any other barcode');
    assert(made() === 9, 'mock mode should never call OFF');
  } finally {
    if (originalMock === undefined) delete process.env.MOSAICO_MOCK;
    else process.env.MOSAICO_MOCK = originalMock;
  }
}

async function verifyFoodLog() {
  const { mkdtempSync, rmSync, existsSync } = await import('fs');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { GET, POST } = await import('../app/api/food/log/route');
  const { closeFoodLog, parseEntry } = await import('../lib/food/log');
  const { createSession, SESSION_COOKIE: COOKIE } = await import('../lib/auth/session');

  const dir = mkdtempSync(join(tmpdir(), 'mosaico-log-'));
  const env = { dir: process.env.MOSAICO_DATA_DIR, mock: process.env.MOSAICO_MOCK };
  process.env.MOSAICO_DATA_DIR = dir;
  delete process.env.MOSAICO_MOCK;
  const alice = `${COOKIE}=${createSession('Alice', 'a-code')}`;
  const bob = `${COOKIE}=${createSession('Bob', 'b-code')}`;
  const get = (cookie?: string, q = '') =>
    GET(new NextRequest(`http://localhost:3000/api/food/log${q}`, { headers: cookie ? { cookie } : {} }));
  const post = (body: unknown, cookie = alice) =>
    POST(new NextRequest('http://localhost:3000/api/food/log', { method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json' } }));

  try {
    assert((await get()).status === 401, 'the food log should need a session');
    const added = await post({ food: { name: 'Nutella', brand: 'Ferrero', kcalPerServing: 80, source: 'openfoodfacts', extra: 'x' }, servings: 2, source: 'device', place: { name: 'Grocer', lat: 3.1, lng: 101.6 } });
    const { entry } = await getJson(added) as { entry: Record<string, unknown> };
    assert(added.status === 201 && entry.kcal === 160 && entry.memberId === 'Alice', 'kcal should be servings x kcalPerServing, for the session member');
    assert(!('extra' in (entry.food as object)), 'only the contract food fields should be stored');

    closeFoodLog(); // as a restart would
    const mine = (await getJson(await get(alice))) as { entries: { id: string }[] };
    assert(mine.entries.some((e) => e.id === entry.id), 'an entry should still be there after a restart');
    const theirs = (await getJson(await get(bob))) as { entries: unknown[] };
    assert(theirs.entries.length === 0, 'another member must not see it');
    assert(existsSync(join(dir, 'mosaico.db')), 'the log should live in MOSAICO_DATA_DIR');

    assert((await get(alice, '?days=0')).status === 400 && (await get(alice, '?days=91')).status === 400, 'days is 1 to 90');
    const bad = await POST(new NextRequest('http://localhost:3000/api/food/log', { method: 'POST', body: '{nope', headers: { cookie: alice } }));
    assert(bad.status === 400, 'a non-JSON body should be 400');
    for (const [input, why] of [
      [{ food: { source: 'manual' }, kcal: 1 }, 'a food without a name'],
      [{ food: { name: 'x', source: 'web' }, kcal: 1 }, 'an unknown food source'],
      [{ food: { name: 'x', source: 'manual' } }, 'no kcal at all'],
      [{ food: { name: 'x', source: 'manual' }, kcal: -5 }, 'negative kcal'],
      [{ food: { name: 'x', source: 'manual' }, kcal: 1, servings: 0 }, 'zero servings'],
      [{ food: { name: 'x', source: 'manual' }, kcal: 1, at: 'yesterday' }, 'a bad time'],
      [{ food: { name: 'x', source: 'manual' }, kcal: 1, source: 'phone' }, 'an unknown entry source'],
    ] as const) {
      assert(typeof parseEntry(input as never) === 'string', `${why} should be refused`);
    }

    // Mock mode: a week of entries, in memory only.
    process.env.MOSAICO_MOCK = '1';
    const week = (await getJson(await get(alice, '?days=7'))) as { entries: { at: string; memberId: string }[] };
    const days = new Set(week.entries.map((e) => e.at.slice(0, 10)));
    assert(week.entries.length >= 15 && days.size >= 6, `mock mode should show a week of entries (got ${week.entries.length} over ${days.size} days)`);
    assert(week.entries.every((e) => e.memberId === 'Alice'), 'mock entries belong to the member asking');
    delete process.env.MOSAICO_MOCK;
    const real = (await getJson(await get(alice))) as { entries: unknown[] };
    assert(real.entries.length === 1, 'mock entries must never reach the real log');
  } finally {
    closeFoodLog();
    rmSync(dir, { recursive: true, force: true });
    if (env.dir === undefined) delete process.env.MOSAICO_DATA_DIR;
    else process.env.MOSAICO_DATA_DIR = env.dir;
    if (env.mock === undefined) delete process.env.MOSAICO_MOCK;
    else process.env.MOSAICO_MOCK = env.mock;
  }
}

async function verifyScan() {
  const { mkdtempSync, rmSync } = await import('fs');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { createScanHandler, startOfKlDay } = await import('../lib/scan/pipeline');
  const { GET: twinRoute } = await import('../app/api/twin/route');
  const { closeFoodLog, listEntries } = await import('../lib/food/log');
  const { readEvents } = await import('../lib/device/voice');
  const { createSession, SESSION_COOKIE: COOKIE } = await import('../lib/auth/session');

  // Days are counted in Kuala Lumpur (UTC+8).
  assert(
    startOfKlDay(new Date('2026-11-28T17:00:00Z')).toISOString() === '2026-11-28T16:00:00.000Z',
    '01:00 in Kuala Lumpur belongs to that day, which began at 16:00 UTC',
  );
  const lifts = readEvents({ uptime: 9, events: [{ seq: 4, type: 'lifted' }, { seq: 5, type: 'placed' }] }, { seq: 3, uptime: 8 });
  assert(lifts.events.map((e) => e.type).join() === 'lifted,placed', 'readEvents should return new events of every type');

  const dir = mkdtempSync(join(tmpdir(), 'mosaico-scan-'));
  const keys = ['MOSAICO_DATA_DIR', 'MOSAICO_MOCK', 'DEVICE_BASE_URL', 'PROCESSOR_URL', 'PROCESSOR_TOKEN'] as const;
  const env = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.MOSAICO_DATA_DIR = dir;
  const member = `${COOKIE}=${createSession('Scanner', 'scan-code')}`;
  const req = (path: string, cookie: string | null = member, method = 'POST') =>
    new NextRequest(`http://localhost:3000${path}`, { method, headers: cookie ? { cookie } : {} });

  let reading: Record<string, unknown> = {};
  let photoReading: Record<string, unknown> = { isFood: false };
  const seen: { url: string; init?: RequestInit }[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    seen.push({ url, init });
    if (url === 'http://device.test/api/lua/twin/capture') return Response.json({ ok: true, path: '/captures/latest.jpg' });
    if (url === 'http://device.test/files/captures/latest.jpg') {
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { headers: { 'content-type': 'image/jpeg' } });
    }
    if (url === 'http://proc.test/v1/image') return Response.json(reading);
    if (url === 'http://proc.test/v1/food-photo') return Response.json(photoReading);
    if (url.startsWith('https://world.openfoodfacts.org/api/v2/product/9556001234567')) {
      return Response.json({ status: 1, product: { product_name: 'Malt drink', brands: 'Example', serving_size: '28 g', nutriments: { 'energy-kcal_serving': 120, 'energy-kcal_100g': 430 } } });
    }
    if (url === 'http://device.test/api/lua/twin/verdict') return new Response(null, { status: 204 });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  // Each call moves the clock 6 s, past the 5 s cooldown between scans.
  let clock = Date.parse('2026-11-28T04:00:00Z');
  const scan = createScanHandler({ fetchImpl: fake, now: () => new Date((clock += 6000)) });

  try {
    for (const k of keys.slice(1)) delete process.env[k];
    assert((await scan(req('/api/scan', null))).status === 401, 'scanning should need a session');
    assert((await scan(req('/api/scan'))).status === 503, 'without a device and processor (and not mock) it should be 503');

    // Mock mode: a simulated lift gives a log entry and a twin result, with no network.
    process.env.MOSAICO_MOCK = '1';
    const mocked = (await getJson(await scan(req('/api/scan')))) as { verdict: { summary: string; food?: { name: string } }; entry?: { kcal: number } };
    assert(mocked.entry?.kcal === 120 && mocked.verdict.food?.name === 'Chocolate malt drink 3-in-1', 'a mock scan should log the mock product');
    const twin = (await getJson(await twinRoute(req('/api/twin', member, 'GET')))) as { verdict: { summary: string } };
    assert(twin.verdict.summary === mocked.verdict.summary, 'the twin should show the member\'s last scan');
    assert(seen.length === 0, 'mock mode should make no network calls');
    delete process.env.MOSAICO_MOCK;
    closeFoodLog();

    // A real scan: capture, processor, barcode lookup, log, device.
    process.env.DEVICE_BASE_URL = 'http://device.test';
    process.env.PROCESSOR_URL = 'http://proc.test/';
    process.env.PROCESSOR_TOKEN = 'proc-token';
    reading = { status: 'ok', barcodes: [{ symbology: 'QR', payload: 'https://x' }, { symbology: 'EAN13', payload: '9556001234567' }], nutrition: { read: 'none' } };
    const real = (await getJson(await scan(req('/api/scan')))) as { verdict: Record<string, unknown>; entry?: { kcal: number; source: string } };
    const proc = seen.find((s) => s.url === 'http://proc.test/v1/image');
    assert(proc && new Headers(proc.init?.headers).get('authorization') === 'Bearer proc-token', 'the processor should get its bearer token');
    assert(new Headers(proc?.init?.headers).get('content-type') === 'image/jpeg', 'the processor should get the JPEG');
    assert(real.entry?.kcal === 120 && real.entry.source === 'device', 'the looked-up product should be logged from the device');
    assert((real.verdict.food as { name: string }).name === 'Malt drink', 'the verdict should carry the looked-up product');
    assert(real.verdict.imageUrl === '/api/device/capture/latest', 'the verdict should point at the capture');
    const toDevice = seen.find((s) => s.url === 'http://device.test/api/lua/twin/verdict');
    assert(toDevice && JSON.parse(String(toDevice.init?.body)).summary === real.verdict.summary, 'the device should be shown the result');
    assert(!JSON.stringify(seen.filter((s) => s.url.startsWith('http://device.test')).map((s) => s.init?.headers ?? {})).includes('proc-token'), 'the processor token must never reach the device');

    // The label when there's no barcode; nothing when neither can be read.
    reading = { status: 'ok', barcodes: [], nutrition: { read: 'label', kcalPerServing: 90, servingSize: '1 bar' } };
    const label = (await getJson(await scan(req('/api/scan')))) as { entry?: { kcal: number; food: { source: string } } };
    assert(label.entry?.kcal === 90 && label.entry.food.source === 'label', 'a label reading should be logged');
    reading = { status: 'ok', barcodes: [], nutrition: { read: 'label', kcalPer100g: 500 } };
    const per100 = (await getJson(await scan(req('/api/scan')))) as { verdict: { signals: string[] }; entry?: unknown };
    assert(!per100.entry && per100.verdict.signals.includes('not logged: no kcal per serving'), 'kcal per 100 g alone should be shown, not logged');
    // Two tabs see the same lift: only one scan runs.
    const slow = createScanHandler({
      fetchImpl: (async (url: string, init?: RequestInit) => {
        if (url.endsWith('/capture')) await new Promise((r) => setTimeout(r, 50));
        return fake(url, init);
      }) as typeof fetch,
      now: () => new Date((clock += 1)),
    });
    const both = await Promise.all([slow(req('/api/scan')), slow(req('/api/scan'))]);
    assert(both.map((r) => r.status).sort().join() === '200,409', 'a second scan while one runs should be 409');
    reading = { status: 'empty', barcodes: [], nutrition: { read: 'none' } };
    const none = (await getJson(await scan(req('/api/scan')))) as { verdict: { summary: string }; entry?: unknown };
    assert(!none.entry && /Couldn't read/.test(none.verdict.summary), 'nothing read should be said plainly, and not logged');
    assert(!seen.some((s) => s.url.endsWith('/v1/food-photo')), 'a scan nobody asked for never sends the photo to be estimated');

    // Unpackaged food, on a scan the person asked for: an estimate with its range, logged only when fairly sure.
    const asked = () => new NextRequest('http://localhost:3000/api/scan', { method: 'POST', headers: { cookie: member, 'content-type': 'application/json' }, body: '{"photo":true}' });
    photoReading = { isFood: true, dish: 'Chicken rice', kcalLow: 550, kcalHigh: 700, confidence: 'medium' };
    const dish = (await getJson(await scan(asked()))) as { verdict: { summary: string; signals: string[]; food: { source: string; estimate: boolean; kcalLow: number } }; entry?: { kcal: number } };
    assert(dish.entry?.kcal === 625 && dish.verdict.food.source === 'photo' && dish.verdict.food.estimate === true, 'a photo estimate is logged at the middle of its range, marked as an estimate');
    assert(dish.verdict.summary === 'Chicken rice: about 550 to 700 kcal.' && dish.verdict.signals.includes('an estimate from the photo, not a label'), 'the range is shown, and that it is an estimate');
    photoReading = { isFood: true, dish: 'Some kuih', kcalLow: 80, kcalHigh: 400, confidence: 'low' };
    const unsure = (await getJson(await scan(asked()))) as { verdict: { signals: string[] }; entry?: unknown };
    assert(!unsure.entry && unsure.verdict.signals.includes('not logged: the estimate is too unsure'), 'an unsure estimate is shown but not logged');
    photoReading = { isFood: false };
    assert(/Couldn't read/.test(((await getJson(await scan(asked()))) as { verdict: { summary: string } }).verdict.summary), 'a photo that is not food reads as nothing');
    // Linking: the device then scans and counts steps for its member only; the device is told a first name, nothing else.
    const { createLinkHandlers, linkedMember } = await import('../lib/device/link');
    const link = createLinkHandlers(fake);
    const other = `${COOKIE}=${createSession('Other Person', 'other-code')}`;
    const linkReq = (method: string, cookie: string | null = member) => new NextRequest('http://localhost:3000/api/device/link', { method, headers: cookie ? { cookie } : {} });
    assert((await link.POST(linkReq('POST', null))).status === 401, 'linking needs a session');
    assert(((await getJson(await link.GET(linkReq('GET')))) as { linkedTo: unknown }).linkedTo === null, 'the device starts unlinked');
    const linked = (await getJson(await link.POST(linkReq('POST')))) as { linkedTo: string; mine: boolean };
    assert(linked.linkedTo === 'Scanner' && linked.mine && linkedMember() === 'Scanner', 'a member links the device to their account');
    const told = seen.filter((s) => s.url === 'http://device.test/api/lua/twin/link').pop();
    assert(told && String(told.init?.body) === '{"name":"Scanner"}' && !JSON.stringify(told.init).includes('scan-code'), 'the device is told a first name and never the member code');
    const denied = await scan(new NextRequest('http://localhost:3000/api/scan', { method: 'POST', headers: { cookie: other } }));
    assert(denied.status === 403 && /linked to Scanner/.test(((await getJson(denied)) as { error: string }).error), "another member can't scan with a linked device");
    assert((await link.DELETE(linkReq('DELETE', other))).status === 409 && linkedMember() === 'Scanner', "another member can't unlink it");
    const theirTwin = (await getJson(await twinRoute(req('/api/twin', other, 'GET')))) as { device: { operator: string; mine: boolean } };
    assert(theirTwin.device.operator === 'Scanner' && theirTwin.device.mine === false, 'the twin says whose device it is');
    assert(((await getJson(await link.DELETE(linkReq('DELETE')))) as { linkedTo: unknown }).linkedTo === null, 'its member can unlink it');
    const today = listEntries('Scanner', startOfKlDay(new Date('2026-11-28T04:00:00Z')));
    assert(today.length === 3, `only the barcode, label and sure photo readings should be in the log (got ${today.length})`);
  } finally {
    closeFoodLog();
    rmSync(dir, { recursive: true, force: true });
    for (const k of keys) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
  }
}

async function verifyStravaLink() {
  const { mkdtempSync, rmSync } = await import('fs');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { createStravaHandlers, createTokenSource, stravaStatus } = await import('../lib/strava/link');
  const { closeDataDb } = await import('../lib/data/db');
  const { createSession, SESSION_COOKIE: COOKIE } = await import('../lib/auth/session');

  const dir = mkdtempSync(join(tmpdir(), 'mosaico-strava-'));
  const keys = ['MOSAICO_DATA_DIR', 'MOSAICO_MOCK', 'STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET', 'STRAVA_REDIRECT_URI'] as const;
  const env = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.MOSAICO_DATA_DIR = dir;

  let t = Date.parse('2026-11-28T04:00:00Z');
  const seen: { url: string; body: string }[] = [];
  let refreshAnswer: 'ok' | 'revoked' = 'ok';
  const fakeStrava = (async (url: string, init?: RequestInit) => {
    const body = String(init?.body ?? '');
    seen.push({ url, body });
    if (url === 'https://www.strava.com/oauth/token') {
      const b = JSON.parse(body) as Record<string, string>;
      assert(b.client_secret === 'strava-secret', 'the token call should carry the client secret (server side)');
      if (b.grant_type === 'authorization_code') {
        return Response.json({ access_token: 'acc-1', refresh_token: 'ref-1', expires_at: t / 1000 + 21600, athlete: { id: 4242 } });
      }
      if (refreshAnswer === 'revoked') return Response.json({ message: 'Bad Request' }, { status: 400 });
      assert(b.grant_type === 'refresh_token' && b.refresh_token === 'ref-1', 'an expired token should be refreshed with the refresh token');
      return Response.json({ access_token: 'acc-2', refresh_token: 'ref-2', expires_at: t / 1000 + 21600 });
    }
    if (url === 'https://www.strava.com/oauth/deauthorize') return Response.json({ access_token: 'x' });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  const strava = createStravaHandlers({ fetchImpl: fakeStrava, now: () => t });
  const tokens = createTokenSource({ fetchImpl: fakeStrava, now: () => t });
  const alice = `${COOKIE}=${createSession('Alice', 'a-code')}`;
  const req = (path: string, cookie: string | null = alice, init: { method?: string; headers?: Record<string, string> } = {}) =>
    new NextRequest(`http://localhost:3000${path}`, { method: init.method ?? 'GET', headers: { ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) } });

  try {
    assert((await strava.connect(req('/api/strava/connect', null))).status === 401, 'connecting should need a session');
    assert((await strava.connect(req('/api/strava/connect'))).status === 503, 'without client credentials it should be 503');
    assert((await getJson(await strava.status(req('/api/strava/status')))).configured === false, 'status should say Strava is not set up');

    process.env.STRAVA_CLIENT_ID = '12345';
    process.env.STRAVA_CLIENT_SECRET = 'strava-secret';
    const go = await strava.connect(req('/api/strava/connect'));
    const to = new URL(go.headers.get('location') ?? '');
    assert(go.status === 307 && to.origin === 'https://www.strava.com' && to.pathname === '/oauth/authorize', 'connect should send the member to Strava');
    assert(to.searchParams.get('scope') === 'read,activity:read', 'only read and activity:read should be asked for');
    assert(to.searchParams.get('redirect_uri') === 'http://localhost:3000/api/strava/callback', 'Strava should come back to the callback');
    assert(!to.toString().includes('strava-secret'), 'the client secret must never go to the browser');
    const state = to.searchParams.get('state') ?? '';
    assert(state.length >= 32, 'the state should be long and random');

    // The callback arrives without the session cookie (SameSite=Strict, cross-site); the state names the member.
    assert(
      (await strava.callback(req(`/api/strava/callback?state=${state}&code=c1&scope=read`, null))).headers.get('content-type')?.includes('html'),
      'the callback should answer a page',
    );
    assert(stravaStatus('Alice').connected === false, 'a link without activity:read should be refused');
    const again = await strava.connect(req('/api/strava/connect'));
    const state2 = new URL(again.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const back = await strava.callback(req(`/api/strava/callback?state=${state2}&code=c2&scope=read,activity:read`, null));
    const html = await back.text();
    assert(html.includes('url=/?strava=connected') && !html.includes('acc-1') && !html.includes('ref-1'), 'the callback should link the member and never show a token');
    const replay = await strava.callback(req(`/api/strava/callback?state=${state2}&code=c3&scope=read,activity:read`, null));
    assert((await replay.text()).includes('strava=expired'), 'a state should work only once');
    const status = (await getJson(await strava.status(req('/api/strava/status')))) as Record<string, unknown>;
    assert(status.connected === true && status.athleteId === '4242', 'status should say Alice is linked');
    assert(!JSON.stringify(status).includes('acc-') && !JSON.stringify(status).includes('ref-'), 'status must never return a token');
    const bob = `${COOKIE}=${createSession('Bob', 'b-code')}`;
    assert((await getJson(await strava.status(req('/api/strava/status', bob)))).connected === false, "another member must not get Alice's link");

    // Survives a restart; refreshes on expiry.
    closeDataDb();
    assert((await tokens('Alice')) === 'acc-1', 'the link should survive a restart');
    t += 6 * 3600 * 1000;
    assert((await tokens('Alice')) === 'acc-2', 'an expired token should be refreshed');
    assert((await tokens('Alice')) === 'acc-2', 'the refreshed token should be kept');
    t += 6 * 3600 * 1000;
    refreshAnswer = 'revoked';
    assert((await tokens('Alice')) === null && stravaStatus('Alice').connected === false, 'a revoked link should be forgotten');

    // Disconnect: cross-site refused; otherwise revoked on Strava and deleted.
    refreshAnswer = 'ok';
    const s3 = new URL((await strava.connect(req('/api/strava/connect'))).headers.get('location') ?? '').searchParams.get('state') ?? '';
    await strava.callback(req(`/api/strava/callback?state=${s3}&code=c4&scope=read,activity:read`, null));
    assert((await strava.disconnect(req('/api/strava/disconnect', alice, { method: 'POST', headers: { origin: 'https://evil.example' } }))).status === 403, 'a cross-site disconnect should be refused');
    const off = await strava.disconnect(req('/api/strava/disconnect', alice, { method: 'POST' }));
    assert(off.status === 200 && stravaStatus('Alice').connected === false, 'disconnect should remove the tokens');
    assert(seen.some((s) => s.url === 'https://www.strava.com/oauth/deauthorize'), 'disconnect should revoke access on Strava');

    // Mock mode: links a mock athlete with no Strava.
    process.env.MOSAICO_MOCK = '1';
    const calls = seen.length;
    const mock = await strava.connect(req('/api/strava/connect'));
    assert(mock.status === 307 && (mock.headers.get('location') ?? '').endsWith('/?strava=connected'), 'mock connect should come straight back');
    assert(stravaStatus('Alice').connected === true && seen.length === calls, 'mock mode should link without calling Strava');
  } finally {
    closeDataDb();
    rmSync(dir, { recursive: true, force: true });
    for (const k of keys) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
  }
}

async function verifyStravaActivities() {
  const { mkdtempSync, rmSync } = await import('fs');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { createActivitiesHandler, toActivity, mockActivities } = await import('../lib/strava/activities');
  const { createStravaHandlers } = await import('../lib/strava/link');
  const { decodePolyline, encodePolyline } = await import('../lib/strava/polyline');
  const { closeDataDb } = await import('../lib/data/db');
  const { createSession, SESSION_COOKIE: COOKIE } = await import('../lib/auth/session');

  // The polyline codec round-trips, and decodes Google's published example.
  const sample = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert(
    JSON.stringify(sample) === JSON.stringify([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]),
    'the polyline decoder should match the reference example',
  );
  assert(encodePolyline(sample) === '_p~iF~ps|U_ulLnnqC_mqNvxq`@', 'the encoder should reproduce it');

  const act = toActivity({ id: 7, sport_type: 'Ride', start_date: '2026-11-27T22:00:00Z', distance: 20100, moving_time: 3600, kilojoules: 512.4, map: { summary_polyline: 'abc' }, private_note: 'x' });
  assert(act?.type === 'Ride' && act.kcal === 512 && act.polyline === 'abc' && !('private_note' in act), 'kJ should stand in for kcal, and only contract fields kept');
  assert(toActivity({ id: 8, start_date: '2026-11-27T22:00:00Z', calories: 300, kilojoules: 900 })?.kcal === 300, 'calories should win over kJ');
  assert(toActivity({ id: 9, start_date: '2026-11-27T22:00:00Z' })?.kcal === undefined, 'no energy figure should leave kcal unknown');
  assert(toActivity({ id: 10, start_date: 'soon' }) === null && toActivity(null) === null, 'malformed activities should be dropped');

  const dir = mkdtempSync(join(tmpdir(), 'mosaico-acts-'));
  const keys = ['MOSAICO_DATA_DIR', 'MOSAICO_MOCK', 'STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET'] as const;
  const env = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.MOSAICO_DATA_DIR = dir;
  process.env.STRAVA_CLIENT_ID = '12345';
  process.env.STRAVA_CLIENT_SECRET = 'strava-secret';

  let t = Date.parse('2026-11-28T04:00:00Z');
  let apiCalls = 0;
  // A function, so TypeScript doesn't narrow the count after each assert.
  const made = () => apiCalls;
  let api: 'ok' | 'busy' = 'ok';
  const fake = (async (url: string, init?: RequestInit) => {
    if (url === 'https://www.strava.com/oauth/token') {
      return Response.json({ access_token: 'acc-1', refresh_token: 'ref-1', expires_at: t / 1000 + 86400, athlete: { id: 1 } });
    }
    if (url.startsWith('https://www.strava.com/api/v3/athlete/activities?')) {
      apiCalls++;
      assert(new Headers(init?.headers).get('authorization') === 'Bearer acc-1', 'activities should be fetched with the member token');
      const after = Number(new URL(url).searchParams.get('after'));
      assert(after === Math.floor(t / 1000) - 30 * 86400, 'only the last 30 days should be asked for');
      if (api === 'busy') return Response.json({}, { status: 429 });
      return Response.json([
        { id: 1, sport_type: 'Run', start_date: '2026-11-26T22:00:00Z', distance: 5000, moving_time: 1700, calories: 350 },
        { id: 2, sport_type: 'Walk', start_date: '2026-11-27T22:00:00Z', distance: 3000, moving_time: 2400 },
      ]);
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  const strava = createStravaHandlers({ fetchImpl: fake, now: () => t });
  const GET = createActivitiesHandler({ fetchImpl: fake, now: () => t });
  const alice = `${COOKIE}=${createSession('Alice', 'a-code')}`;
  const req = (path: string, cookie: string | null = alice) =>
    new NextRequest(`http://localhost:3000${path}`, { headers: cookie ? { cookie } : {} });

  try {
    assert((await GET(req('/api/strava/activities', null))).status === 401, 'activities should need a session');
    const unlinked = (await getJson(await GET(req('/api/strava/activities')))) as { linked: boolean };
    assert(unlinked.linked === false && made() === 0, 'an unlinked member should get no activities and no Strava call');

    const s = new URL((await strava.connect(req('/api/strava/connect'))).headers.get('location') ?? '').searchParams.get('state');
    await strava.callback(req(`/api/strava/callback?state=${s}&code=c&scope=read,activity:read`, null));

    const first = (await getJson(await GET(req('/api/strava/activities')))) as { activities: { id: string }[]; cached: boolean };
    assert(first.activities.map((a) => a.id).join() === '2,1' && first.cached === false && made() === 1, 'a linked member should get their activities, newest first');
    t += 10 * 60 * 1000;
    const second = (await getJson(await GET(req('/api/strava/activities')))) as { cached: boolean };
    assert(second.cached === true && made() === 1, 'a repeat load within 15 minutes should not call Strava');
    t += 6 * 60 * 1000;
    api = 'busy';
    const stale = (await getJson(await GET(req('/api/strava/activities')))) as { stale?: boolean; activities: unknown[] };
    assert(stale.stale === true && stale.activities.length === 2 && made() === 2, 'when Strava is busy the last list should be served');
    api = 'ok';
    t += 1000;
    await GET(req('/api/strava/activities'));
    assert(made() === 3, 'after 15 minutes the list should be fetched again');

    const bob = `${COOKIE}=${createSession('Bob', 'b-code')}`;
    assert(((await getJson(await GET(req('/api/strava/activities', bob)))) as { linked: boolean }).linked === false, "Bob must not get Alice's activities");

    await strava.disconnect(new NextRequest('http://localhost:3000/api/strava/disconnect', { method: 'POST', headers: { cookie: alice } }));
    assert(((await getJson(await GET(req('/api/strava/activities')))) as { linked: boolean }).linked === false, 'after disconnect no activities should be served, cached or not');

    // Mock mode: a month of activities with routes, no Strava app.
    process.env.MOSAICO_MOCK = '1';
    const calls = made();
    const mock = (await getJson(await GET(req('/api/strava/activities')))) as { activities: { polyline?: string; kcal?: number }[] };
    assert(mock.activities.length >= 10 && mock.activities.every((a) => a.polyline && a.kcal), 'mock mode should give a month of activities with routes and kcal');
    assert(made() === calls, 'mock mode should never call Strava');
    assert(decodePolyline(mockActivities(new Date(t))[0].polyline as string).length === 13, 'mock routes should decode');
  } finally {
    closeDataDb();
    rmSync(dir, { recursive: true, force: true });
    for (const k of keys) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
  }
}

async function verifyDietProgress() {
  const { mkdtempSync, rmSync } = await import('fs');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { GET: diet } = await import('../app/api/diet/route');
  const { PUT: putBudget } = await import('../app/api/diet/budget/route');
  const { buildProgress, klDay, remaining } = await import('../lib/diet/progress');
  const { budgetImpact } = await import('../lib/scan/pipeline');
  const { listEntries } = await import('../lib/food/log');
  const { closeDataDb } = await import('../lib/data/db');
  const { createSession, SESSION_COOKIE: COOKIE } = await import('../lib/auth/session');

  assert(remaining(2000, 1500, 300) === 800 && remaining(null, 1500, 300) === null, 'left = budget - eaten + burned');
  assert(klDay(new Date('2026-11-28T17:00:00Z')) === '2026-11-29', 'days are counted in Kuala Lumpur');
  assert(budgetImpact(500, 1000).level === 'high' && budgetImpact(150, 1000).level === 'medium' && budgetImpact(50, 1000).level === 'low', 'impact should follow the share of what was left');
  assert(budgetImpact(50, 0).level === 'high' && budgetImpact(50, null).level === 'unknown' && budgetImpact(undefined, 1000).level === 'unknown', 'no budget or no kcal is unknown; nothing left is high');

  const dir = mkdtempSync(join(tmpdir(), 'mosaico-diet-'));
  const keys = ['MOSAICO_DATA_DIR', 'MOSAICO_MOCK'] as const;
  const env = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.MOSAICO_DATA_DIR = dir;
  process.env.MOSAICO_MOCK = '1';
  const carol = `${COOKIE}=${createSession('Carol', 'c-code')}`;
  const get = (q: string, cookie: string | null = carol) =>
    diet(new NextRequest(`http://localhost:3000/api/diet${q}`, { headers: cookie ? { cookie } : {} }));
  const put = (body: string, cookie = carol, headers: Record<string, string> = {}) =>
    putBudget(new NextRequest('http://localhost:3000/api/diet/budget', { method: 'PUT', body, headers: { cookie, 'content-type': 'application/json', ...headers } }));

  try {
    assert((await get('?days=7', null)).status === 401, 'diet progression should need a session');
    assert((await get('?days=14')).status === 400, 'only 7 or 30 days');

    type P = { budget: number | null; days: { date: string; eaten: number; burned: number }[]; today: { eaten: number; burned: number; remaining: number | null; items: { kcal: number }[] }; strava: string };
    const week = (await getJson(await get('?days=7'))) as unknown as P;
    const month = (await getJson(await get('?days=30'))) as unknown as P;
    assert(week.days.length === 7 && month.days.length === 30, 'the chart should have 7 and 30 days');
    assert(week.days[6].date === klDay(new Date()), 'the last day should be today in Kuala Lumpur');
    assert(week.days.filter((d) => d.eaten > 0).length >= 6 && week.days.some((d) => d.burned > 0), 'with mock data both lines should have values');
    assert(week.strava === 'linked' && week.budget === null && week.today.remaining === null, 'no budget means no remaining figure');

    assert((await put('{"dailyKcal": 100}')).status === 400 && (await put('{"dailyKcal": 2000.5}')).status === 400, 'the budget is a whole number from 500 to 6000');
    assert((await put('{"dailyKcal": 2000}', carol, { origin: 'https://evil.example' })).status === 403, 'a cross-site budget change should be refused');
    assert((await put('{"dailyKcal": 2000}')).status === 200, 'a valid budget should be saved');

    const withBudget = (await getJson(await get('?days=7'))) as unknown as P;
    const loggedToday = withBudget.today.items.reduce((s, e) => s + e.kcal, 0);
    assert(Math.round(loggedToday) === withBudget.today.eaten, "today's eaten should match today's log entries");
    assert(withBudget.today.remaining === 2000 - withBudget.today.eaten + withBudget.today.burned, "today's remaining budget should match the log");

    const dave = `${COOKIE}=${createSession('Dave', 'd-code')}`;
    assert(((await getJson(await get('?days=7', dave))) as unknown as P).budget === null, "one member's budget is theirs alone");

    // Burned comes only from linked Strava; the shape holds without it.
    const p = buildProgress('Carol', 7, new Date(), { kind: 'unlinked' });
    assert(p.strava === 'unlinked' && p.days.every((d) => d.burned === 0) && p.today.device === null, 'without Strava or device steps nothing is burned');

    // Steps the device counted: the day's highest total, per member, counted once however often it is read.
    const { normalizeActivity, saveDeviceActivity } = await import('../lib/device/activity');
    const day = klDay(new Date());
    const counted = normalizeActivity({ steps: 1200, kcal: 25.4, distance_m: 846, day, walking: true, estimate: true, weight_kg: 55 });
    assert(counted !== null && counted.distanceM === 846 && counted.walking, 'device activity is read into the twin shape');
    assert(normalizeActivity({ steps: 'many', kcal: 1, day }) === null && normalizeActivity({ steps: 1, kcal: 1, day: 'today' }) === null, 'malformed activity is dropped');
    saveDeviceActivity('Carol', counted);
    saveDeviceActivity('Carol', counted);
    saveDeviceActivity('Carol', { ...counted, steps: 900, kcal: 19 }); // the device restarted and lost a few steps
    const walked = buildProgress('Carol', 7, new Date(), { kind: 'unlinked' });
    assert(walked.today.device?.steps === 1200 && walked.today.burned === 25, 'device steps count once as burned kcal');
    assert(buildProgress('Dave', 7, new Date(), { kind: 'unlinked' }).today.device === null, "one member's steps are theirs alone");
    assert(listEntries('Carol', new Date(Date.now() - 8 * 86_400_000)).length > 0, 'the mock log should have entries');
    assert((await put('{"dailyKcal": null}')).status === 200 && ((await getJson(await get('?days=7'))) as unknown as P).budget === null, 'the budget can be cleared');
  } finally {
    closeDataDb();
    rmSync(dir, { recursive: true, force: true });
    for (const k of keys) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
  }
}

async function verifyOrbit() {
  const { mkdtempSync, rmSync } = await import('fs');
  const { tmpdir } = await import('os');
  const { join } = await import('path');
  const { buildOrbit } = await import('../lib/orbit/build');
  const { encodePolyline } = await import('../lib/strava/polyline');
  const { GET: orbitRoute } = await import('../app/api/orbit/route');
  const { addEntry } = await import('../lib/food/log');
  const { closeDataDb } = await import('../lib/data/db');
  const { createSession, SESSION_COOKIE: COOKIE } = await import('../lib/auth/session');

  const grocer = { name: 'Grocer', lat: 3.139, lng: 101.687 };
  const entry = (at: string, name: string, kcal: number, place?: object) =>
    ({ id: at + name, memberId: 'A', at, food: { name, source: 'manual' }, servings: 1, kcal, source: 'manual', ...(place ? { place } : {}) }) as never;
  const route = encodePolyline([[3.13, 101.68], [3.14, 101.69], [3.15, 101.7]]);
  const o = buildOrbit(
    [
      entry('2026-11-26T02:00:00Z', 'Banana', 105, grocer),
      entry('2026-11-26T03:00:00Z', 'Banana', 105, grocer),
      entry('2026-11-27T02:00:00Z', 'Malt drink', 120, grocer),
      entry('2026-11-27T05:00:00Z', 'Roti canai', 301, { name: 'Mamak', lat: 3.147, lng: 101.695 }),
      entry('2026-11-27T06:00:00Z', 'Home snack', 90),
    ],
    [
      { id: '1', type: 'Run', start: '2026-11-26T00:00:00Z', distanceM: 1, movingTimeS: 1, polyline: route },
      { id: '2', type: 'Run', start: '2026-11-27T00:00:00Z', distanceM: 1, movingTimeS: 1, polyline: route },
      { id: '3', type: 'Walk', start: '2026-11-27T00:00:00Z', distanceM: 1, movingTimeS: 1 },
    ],
  );
  assert(o.places.length === 2 && o.places[0].name === 'Grocer', 'places with coordinates should be grouped, busiest first');
  assert(o.places[0].visits === 2, 'visits should count distinct days, not entries');
  assert(
    JSON.stringify(o.places[0].notes) === JSON.stringify([{ title: 'Banana', count: 2, kcal: 210 }, { title: 'Malt drink', count: 1, kcal: 120 }]),
    'notes should list each item with its count and kcal',
  );
  assert(o.routes.length === 1, 'the same route run twice should be one route');
  assert(o.heat.length > 0 && Math.max(...o.heat.map((h) => h[2])) === 1 && o.heat.every((h) => h[2] > 0 && h[2] <= 1), 'heat weights should be scaled to at most 1');
  assert(buildOrbit([], []).places.length === 0, 'no data should give an empty orbit');

  const dir = mkdtempSync(join(tmpdir(), 'mosaico-orbit-'));
  const keys = ['MOSAICO_DATA_DIR', 'MOSAICO_MOCK'] as const;
  const env = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.MOSAICO_DATA_DIR = dir;
  const erin = `${COOKIE}=${createSession('Erin', 'e-code')}`;
  const frank = `${COOKIE}=${createSession('Frank', 'f-code')}`;
  const get = (cookie: string | null) => orbitRoute(new NextRequest('http://localhost:3000/api/orbit', { headers: cookie ? { cookie } : {} }));

  try {
    assert((await get(null)).status === 401, 'the orbit should need a session');

    // Mock mode: heat, two routes, places whose notes list items, kcal and visits.
    process.env.MOSAICO_MOCK = '1';
    const mock = (await getJson(await get(erin))) as unknown as { places: { notes: unknown[]; visits: number }[]; heat: unknown[]; routes: unknown[] };
    assert(mock.routes.length === 2 && mock.heat.length > 0, 'mock mode should show heat and two routes');
    assert(mock.places.length >= 2 && mock.places.every((p) => p.notes.length > 0 && p.visits > 0), 'mock places should carry notes and visits');
    delete process.env.MOSAICO_MOCK;
    closeDataDb();

    // Only the signed-in member's places.
    addEntry('Erin', { at: new Date().toISOString(), food: { name: 'Kopi', source: 'manual' }, servings: 1, kcal: 80, source: 'manual', place: { name: 'Kopitiam', lat: 3.1, lng: 101.6 } });
    const mine = (await getJson(await get(erin))) as unknown as { places: { name: string }[] };
    const theirs = (await getJson(await get(frank))) as unknown as { places: unknown[] };
    assert(mine.places.some((p) => p.name === 'Kopitiam') && theirs.places.length === 0, "the orbit should show only the member's own places");
  } finally {
    closeDataDb();
    rmSync(dir, { recursive: true, force: true });
    for (const k of keys) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
  }
}

async function main() {
  await verifyOrbit();
  await verifyDietProgress();
  await verifyStravaActivities();
  await verifyStravaLink();
  await verifyScan();
  await verifyFoodLog();
  await verifyBarcodeLookup();
  await verifyDeviceVoiceBridge();
  await verifyTeamRoutes();
  await verifyDeviceProxy();
  await verifyDevicePoller();
  await verifySignInRaceAndGates();
  await verifySignIn();
  await verifyFaceMoods();
  await verifyRadarPlacement();
  await verifyRadarFeed();
  await verifyHealthRoute();
  await verifyTwinRouteAndEnvironmentRows();
  await verifyGenerateAgoraTokenRoute();
  await verifyGenerateAgoraTokenReplacesZeroUid();
  await verifyChatCompletionsMissingEnv();
  await verifyChatCompletionsInvalidJson();
  await verifyChatCompletionsSseDone();
  await verifyInviteAgentValidation();
  await verifyInviteAgentSuccess();
  await verifyStopConversationValidation();
  await verifyStopConversationSuccess();

  console.log('API contract checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
