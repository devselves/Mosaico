import { createStravaHandlers } from '@/lib/strava/link';

// GET /api/strava/connect (docs/contracts.md section 8).
export const GET = createStravaHandlers().connect;
