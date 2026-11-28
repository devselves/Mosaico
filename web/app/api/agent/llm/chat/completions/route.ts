import { createAgentLlmHandler } from '@/lib/agent/llm';

// POST /api/agent/llm/chat/completions: the voice agent's model. Called by Agora's
// cloud with a per-call key (no session); answers with Claude through Claude Code.
export const POST = createAgentLlmHandler();
