import { createStravaHandlers } from '@/lib/strava/link';

// POST /api/strava/disconnect (docs/contracts.md section 8).
export const POST = createStravaHandlers().disconnect;
