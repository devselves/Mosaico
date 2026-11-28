import { createActivitiesHandler } from '@/lib/strava/activities';

// GET /api/strava/activities: the member's last 30 days of Strava activities (cached 15 min).
export const GET = createActivitiesHandler();
