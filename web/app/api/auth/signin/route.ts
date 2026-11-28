import { createSignInHandler } from '@/lib/auth/signin';

// POST /api/auth/signin { code }: devself member code in, httpOnly session cookie out.
export const POST = createSignInHandler();
