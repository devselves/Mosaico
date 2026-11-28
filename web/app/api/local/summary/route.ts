import { createLocalSummaryHandler } from '@/lib/local/summary';

// GET /api/local/summary: twin and the linked member's day, for local tools (loopback + MOSAICO_LOCAL_TOKEN).
export const GET = createLocalSummaryHandler();
