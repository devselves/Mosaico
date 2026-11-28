import { createScanHandler } from '@/lib/scan/pipeline';

// POST /api/scan: capture, read, look up, log and show one product (#32).
export const POST = createScanHandler();
