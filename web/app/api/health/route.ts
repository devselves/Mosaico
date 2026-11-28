import { NextResponse } from 'next/server';

// Read env at request time, never at build time.
export const dynamic = 'force-dynamic';

// Reports whether required config is present. Never returns the values.
export function GET() {
  const checks = {
    agoraAppId: Boolean(process.env.NEXT_PUBLIC_AGORA_APP_ID),
    agoraAppCertificate: Boolean(process.env.NEXT_AGORA_APP_CERTIFICATE),
  };
  const ok = Object.values(checks).every(Boolean);

  return NextResponse.json(
    { status: ok ? 'ok' : 'misconfigured', checks, time: new Date().toISOString() },
    { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
