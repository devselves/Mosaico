import { cookies } from 'next/headers';
import LandingPage from '@/components/LandingPage';
import { SignInCard } from '@/components/SignInCard';
import { SESSION_COOKIE, getSession } from '@/lib/auth/session';

// The whole app is for signed-in devself members (docs/contracts.md section 5).
export const dynamic = 'force-dynamic';

export default async function Home() {
  const session = getSession((await cookies()).get(SESSION_COOKIE)?.value);
  return session ? <LandingPage memberName={session.name} /> : <SignInCard />;
}
