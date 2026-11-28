import { createStravaHandlers } from '@/lib/strava/link';

// GET /api/strava/callback (docs/contracts.md section 8).
export const GET = createStravaHandlers().callback;
