import { createTeamHandlers } from '@/lib/team/devself';

// GET /api/team/events: the team's coming events from devself.
const team = createTeamHandlers();
export const GET = team.events;
