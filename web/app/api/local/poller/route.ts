import { pollerGET } from '@/lib/local/summary';

// GET /api/local/poller: recent reads of the board, times only (loopback + MOSAICO_LOCAL_TOKEN).
export const GET = pollerGET;
