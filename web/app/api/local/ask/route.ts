import { createLocalAskHandler } from '@/lib/local/ask';

// POST /api/local/ask: a turn from the device's microphone, answered as the linked member (loopback + MOSAICO_LOCAL_TOKEN).
export const POST = createLocalAskHandler();
