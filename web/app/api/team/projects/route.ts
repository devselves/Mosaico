import { createTeamHandlers } from '@/lib/team/devself';

// GET /api/team/projects: the signed-in member's devself projects.
const team = createTeamHandlers();
export const GET = team.projects;
