import { createStravaHandlers } from '@/lib/strava/link';

// GET /api/strava/status (docs/contracts.md section 8).
export const GET = createStravaHandlers().status;
